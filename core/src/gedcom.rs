//! GEDCOM import (5.5, 5.5.1, 7.0 and .gdz) and export (5.5.1 with a media folder, or 7.0 .gdz).
//!
//! Import goes into a new, empty tree. Record-level tags we don't map are kept in `gedcom_extra`
//! and written back on export, so a round trip through this app loses as little as possible.
//! Things GEDCOM has no standard tag for use underscore tags that other programs ignore:
//! `_KIND` (partnership kind), `_ENDED` (how and when a partnership ended), `_FREL`/`_MREL`
//! (step/guardian links, as Family Tree Maker writes them).

use crate::dates;
use crate::error::{AppError, R};
use crate::family::{add_parent_link, add_partnership, add_person, is_living, current_year};
use crate::journal::{query_rows, Row, Tx};
use crate::media;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as J};
use std::collections::{BTreeMap, HashMap};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

// ---------------------------------------------------------------- parsing

#[derive(Debug, Clone, Default)]
pub struct Node {
    pub xref: Option<String>,
    pub tag: String,
    pub value: String,
    pub children: Vec<Node>,
}

impl Node {
    fn first(&self, tag: &str) -> Option<&Node> {
        self.children.iter().find(|c| c.tag == tag)
    }
    fn all<'a>(&'a self, tag: &'a str) -> impl Iterator<Item = &'a Node> + 'a {
        self.children.iter().filter(move |c| c.tag == tag)
    }
    fn val(&self, tag: &str) -> Option<String> {
        self.first(tag).map(|n| n.value.trim().to_string()).filter(|v| !v.is_empty())
    }
    fn write_lines(&self, level: usize, out: &mut String) {
        out.push_str(&level.to_string());
        if let Some(x) = &self.xref {
            out.push_str(&format!(" @{x}@"));
        }
        out.push(' ');
        out.push_str(&self.tag);
        let mut lines = self.value.split('\n');
        if let Some(first) = lines.next() {
            if !first.is_empty() {
                out.push(' ');
                out.push_str(first);
            }
        }
        out.push('\n');
        for l in lines {
            out.push_str(&format!("{} CONT {l}\n", level + 1));
        }
        for c in &self.children {
            c.write_lines(level + 1, out);
        }
    }
}

const ANSEL_SPECIAL: &[(u8, char)] = &[
    (0xA1, 'Ł'), (0xA2, 'Ø'), (0xA3, 'Đ'), (0xA4, 'Þ'), (0xA5, 'Æ'), (0xA6, 'Œ'), (0xA7, 'ʹ'), (0xA8, '·'), (0xA9, '♭'),
    (0xAA, '®'), (0xAB, '±'), (0xAC, 'Ơ'), (0xAD, 'Ư'), (0xAE, 'ʼ'), (0xB0, 'ʻ'), (0xB1, 'ł'), (0xB2, 'ø'), (0xB3, 'đ'),
    (0xB4, 'þ'), (0xB5, 'æ'), (0xB6, 'œ'), (0xB7, 'ʺ'), (0xB8, 'ı'), (0xB9, '£'), (0xBA, 'ð'), (0xBC, 'ơ'), (0xBD, 'ư'),
    (0xC0, '°'), (0xC1, 'ℓ'), (0xC2, '℗'), (0xC3, '©'), (0xC4, '♯'), (0xC5, '¿'), (0xC6, '¡'), (0xC7, 'ß'), (0xC8, '€'),
];
const ANSEL_COMBINING: &[(u8, char)] = &[
    (0xE0, '\u{0309}'), (0xE1, '\u{0300}'), (0xE2, '\u{0301}'), (0xE3, '\u{0302}'), (0xE4, '\u{0303}'), (0xE5, '\u{0304}'),
    (0xE6, '\u{0306}'), (0xE7, '\u{0307}'), (0xE8, '\u{0308}'), (0xE9, '\u{030C}'), (0xEA, '\u{030A}'), (0xEB, '\u{FE20}'),
    (0xEC, '\u{FE21}'), (0xED, '\u{0315}'), (0xEE, '\u{030B}'), (0xEF, '\u{0310}'), (0xF0, '\u{0327}'), (0xF1, '\u{0328}'),
    (0xF2, '\u{0323}'), (0xF3, '\u{0324}'), (0xF4, '\u{0325}'), (0xF5, '\u{0333}'), (0xF6, '\u{0332}'), (0xF7, '\u{0326}'),
    (0xF8, '\u{031C}'), (0xF9, '\u{032E}'), (0xFA, '\u{FE22}'), (0xFB, '\u{FE23}'), (0xFE, '\u{0313}'),
];

/// Precompose the common Latin letters (so names compare and search as expected).
fn compose(base: char, mark: char) -> Option<char> {
    const TABLE: &[(char, &str, &str)] = &[
        ('\u{0300}', "aeiouAEIOU", "àèìòùÀÈÌÒÙ"),
        ('\u{0301}', "aeiouyAEIOUYcnszCNSZ", "áéíóúýÁÉÍÓÚÝćńśźĆŃŚŹ"),
        ('\u{0302}', "aeiouAEIOU", "âêîôûÂÊÎÔÛ"),
        ('\u{0303}', "anoANO", "ãñõÃÑÕ"),
        ('\u{0308}', "aeiouyAEIOUY", "äëïöüÿÄËÏÖÜŸ"),
        ('\u{0327}', "csCS", "çşÇŞ"),
        ('\u{030A}', "auAU", "åůÅŮ"),
        ('\u{030C}', "cszrenCSZREN", "čšžřěňČŠŽŘĚŇ"),
        ('\u{0328}', "aeAE", "ąęĄĘ"),
    ];
    let (_, from, to) = TABLE.iter().find(|(m, _, _)| *m == mark)?;
    let i = from.chars().position(|c| c == base)?;
    to.chars().nth(i)
}

pub fn decode_ansel(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len());
    let mut marks: Vec<char> = vec![];
    for &b in bytes {
        if b < 0x80 {
            let mut c = b as char;
            let mut rest = vec![];
            for m in marks.drain(..) {
                match compose(c, m) {
                    Some(p) if rest.is_empty() => c = p,
                    _ => rest.push(m),
                }
            }
            out.push(c);
            out.extend(rest);
        } else if let Some((_, m)) = ANSEL_COMBINING.iter().find(|(k, _)| *k == b) {
            marks.push(*m);
        } else if let Some((_, c)) = ANSEL_SPECIAL.iter().find(|(k, _)| *k == b) {
            out.push(*c);
        } else {
            out.push('\u{FFFD}');
        }
    }
    out.extend(marks);
    out
}

/// Bytes to text, honouring a BOM or the header's CHAR tag. Returns the text and the encoding used.
pub fn decode(bytes: &[u8]) -> (String, &'static str) {
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return (String::from_utf8_lossy(rest).into_owned(), "UTF-8");
    }
    if bytes.starts_with(&[0xFF, 0xFE]) || (bytes.len() > 1 && bytes[0] != 0 && bytes[1] == 0) {
        return (encoding_rs::UTF_16LE.decode(bytes).0.into_owned(), "UTF-16");
    }
    if bytes.starts_with(&[0xFE, 0xFF]) || (bytes.len() > 1 && bytes[0] == 0 && bytes[1] != 0) {
        return (encoding_rs::UTF_16BE.decode(bytes).0.into_owned(), "UTF-16");
    }
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(8192)]).to_uppercase();
    let declared = head
        .lines()
        .map(str::trim)
        .find_map(|l| l.strip_prefix("1 CHAR "))
        .map(|v| v.trim().to_string())
        .unwrap_or_default();
    match declared.as_str() {
        "ANSEL" => (decode_ansel(bytes), "ANSEL"),
        "ANSI" | "WINDOWS-1252" | "CP1252" | "IBMPC" | "IBM WINDOWS" | "MACINTOSH" | "ASCII" if std::str::from_utf8(bytes).is_err() => {
            (encoding_rs::WINDOWS_1252.decode(bytes).0.into_owned(), "Windows-1252")
        }
        _ => match std::str::from_utf8(bytes) {
            Ok(s) => (s.to_string(), "UTF-8"),
            Err(_) => (encoding_rs::WINDOWS_1252.decode(bytes).0.into_owned(), "Windows-1252"),
        },
    }
}

/// Parse GEDCOM text into records (level-0 nodes). CONC/CONT are joined into their parent's value.
pub fn parse(text: &str) -> (Vec<Node>, Vec<String>) {
    let mut warnings = vec![];
    let mut roots: Vec<Node> = vec![];
    let mut stack: Vec<Node> = vec![];
    let attach = |stack: &mut Vec<Node>, roots: &mut Vec<Node>| {
        let n = stack.pop().unwrap();
        match stack.last_mut() {
            Some(p) => p.children.push(n),
            None => roots.push(n),
        }
    };
    for (no, raw) in text.split(['\n', '\r']).enumerate() {
        let line = raw.trim_start_matches('\u{FEFF}').trim();
        if line.is_empty() {
            continue;
        }
        let (lvl, rest) = match line.split_once(' ') {
            Some((l, r)) => (l, r),
            None => (line, ""),
        };
        let Ok(mut level) = lvl.parse::<usize>() else {
            warnings.push(format!("line {}: not a GEDCOM line, skipped", no + 1));
            continue;
        };
        let mut rest = rest;
        let mut xref = None;
        if rest.starts_with('@') {
            if let Some(end) = rest[1..].find('@') {
                xref = Some(rest[1..end + 1].to_string());
                rest = rest[end + 2..].trim_start();
            }
        }
        let (tag, value) = match rest.split_once(' ') {
            Some((t, v)) => (t.to_string(), v.to_string()),
            None => (rest.to_string(), String::new()),
        };
        let value = if let Some(v) = value.strip_prefix("@@") { format!("@{v}") } else { value };
        if tag == "CONC" || tag == "CONT" {
            let ok = level >= 1 && level <= stack.len();
            if let Some(p) = stack.get_mut(level.saturating_sub(1)).filter(|_| ok) {
                if tag == "CONT" {
                    p.value.push('\n');
                }
                p.value.push_str(&value);
            }
            continue;
        }
        if level > stack.len() {
            warnings.push(format!("line {}: level jumps from {} to {level}", no + 1, stack.len().saturating_sub(1)));
            level = stack.len();
        }
        while stack.len() > level {
            attach(&mut stack, &mut roots);
        }
        stack.push(Node { xref, tag: tag.to_uppercase(), value, children: vec![] });
    }
    while !stack.is_empty() {
        attach(&mut stack, &mut roots);
    }
    (roots, warnings)
}

// ---------------------------------------------------------------- import

#[derive(Serialize, Debug, Default)]
pub struct ImportReport {
    pub version: String,
    pub encoding: String,
    pub source: String,
    pub people: usize,
    pub families: usize,
    pub sources: usize,
    pub media: usize,
    pub media_missing: Vec<String>,
    pub warnings: Vec<String>,
    pub kept: usize,
}

fn x(v: &str) -> String {
    v.trim().trim_matches('@').to_string()
}

fn kind_from_pedi(v: &str) -> &'static str {
    match v.trim().to_lowercase().as_str() {
        "adopted" => "adoptive",
        "foster" => "foster",
        "step" => "step",
        "guardian" => "guardian",
        _ => "biological",
    }
}

/// `_FREL`/`_MREL` values; `None` means "this partner is not a parent of this child".
fn kind_from_rel(v: &str) -> Option<&'static str> {
    Some(match v.trim().to_lowercase().as_str() {
        "none" => return None,
        "adopted" | "adoptive" => "adoptive",
        "step" => "step",
        "foster" => "foster",
        "guardian" | "ward" => "guardian",
        _ => "biological",
    })
}

fn event_kind(tag: &str) -> Option<(&'static str, &'static str)> {
    Some(match tag {
        "EDUC" => ("education", "Education"),
        "GRAD" => ("education", "Graduation"),
        "RESI" => ("residence", "Residence"),
        "CENS" => ("residence", "Census"),
        "EMIG" => ("migration", "Emigration"),
        "IMMI" => ("migration", "Immigration"),
        "NATU" => ("migration", "Naturalisation"),
        "RELI" => ("religion", "Religion"),
        "CONF" => ("religion", "Confirmation"),
        "FCOM" => ("religion", "First communion"),
        "BARM" => ("religion", "Bar mitzvah"),
        "BASM" => ("religion", "Bat mitzvah"),
        "ORDN" => ("religion", "Ordination"),
        "MILI" | "_MILT" | "_MILI" => ("military", "Military service"),
        "RETI" => ("work", "Retirement"),
        "OCCU" => ("work", "Occupation"),
        "PROP" => ("custom", "Property"),
        "WILL" => ("custom", "Will"),
        "PROB" => ("custom", "Probate"),
        "TITL" => ("award", "Title"),
        "_DEG" | "DSCR" | "NATI" | "IDNO" | "SSN" | "CAST" | "NCHI" | "NMR" => ("custom", "Fact"),
        "EVEN" | "FACT" => ("custom", "Event"),
        _ => return None,
    })
}

struct Ctx<'a> {
    notes: HashMap<String, String>,
    objects: HashMap<String, Node>,
    sources: HashMap<String, i64>,
    report: &'a mut ImportReport,
    base: PathBuf,
}

impl Ctx<'_> {
    fn note_text(&self, n: &Node) -> String {
        let v = n.value.trim();
        if v.starts_with('@') && v.ends_with('@') {
            self.notes.get(&x(v)).cloned().unwrap_or_default()
        } else {
            n.value.clone()
        }
    }

    fn find_file(&self, file: &str) -> Option<PathBuf> {
        let f = file.trim().trim_start_matches("file:///").trim_start_matches("file://");
        let f = f.replace('\\', "/");
        let p = PathBuf::from(&f);
        let candidates = [
            if p.is_absolute() { Some(p.clone()) } else { None },
            Some(self.base.join(&f)),
            p.file_name().map(|n| self.base.join(n)),
            p.file_name().map(|n| self.base.join("media").join(n)),
        ];
        candidates.into_iter().flatten().find(|c| c.is_file())
    }
}

fn date_of(n: &Node) -> Option<String> {
    let d = n.first("DATE")?;
    let v = d.value.trim();
    let phrase = d.val("PHRASE");
    if v.is_empty() {
        return phrase;
    }
    Some(v.to_string())
}

fn set(row: &mut Row, k: &str, v: Option<String>) {
    if let Some(v) = v.filter(|v| !v.trim().is_empty()) {
        row.insert(k.into(), J::String(v));
    }
}

fn parse_name(n: &Node) -> (Option<String>, Option<String>, Option<String>) {
    let v = n.value.trim();
    let (given, surname, suffix) = match (v.find('/'), v.rfind('/')) {
        (Some(a), Some(b)) if b > a => (v[..a].trim(), v[a + 1..b].trim(), v[b + 1..].trim()),
        _ => (v, "", ""),
    };
    let opt = |s: &str| if s.is_empty() { None } else { Some(s.to_string()) };
    let mut surname = n.val("SURN").or(opt(surname));
    if let (Some(pfx), Some(s)) = (n.val("SPFX"), &surname) {
        if !s.to_lowercase().starts_with(&pfx.to_lowercase()) {
            surname = Some(format!("{pfx} {s}"));
        }
    }
    (n.val("GIVN").or(opt(given)), surname, n.val("NSFX").or(opt(suffix)))
}

const INDI_HANDLED: &[&str] = &[
    "NAME", "SEX", "BIRT", "CHR", "BAPM", "DEAT", "BURI", "CREM", "NOTE", "SNOTE", "SOUR", "OBJE", "FAMC", "FAMS", "_PHOTO", "_SUMMARY",
];

fn import_records(tx: &mut Tx, dir: &Path, roots: &[Node], ctx: &mut Ctx) -> R<()> {
    // notes, objects and sources first: people and families refer to them
    for r in roots {
        match (r.tag.as_str(), &r.xref) {
            ("NOTE" | "SNOTE", Some(id)) => {
                ctx.notes.insert(id.clone(), r.value.clone());
            }
            ("OBJE", Some(id)) => {
                ctx.objects.insert(id.clone(), r.clone());
            }
            _ => {}
        }
    }
    let repos: HashMap<String, String> = roots.iter().filter(|r| r.tag == "REPO").filter_map(|r| Some((r.xref.clone()?, r.val("NAME").unwrap_or_default()))).collect();
    for r in roots.iter().filter(|r| r.tag == "SOUR") {
        let Some(id) = &r.xref else { continue };
        let mut row = Row::new();
        set(&mut row, "title", r.val("TITL").or(r.val("ABBR")));
        set(&mut row, "author", r.val("AUTH"));
        set(&mut row, "publisher", r.val("PUBL"));
        set(&mut row, "repository", r.first("REPO").map(|n| repos.get(&x(&n.value)).cloned().unwrap_or_else(|| n.value.clone())));
        set(&mut row, "url", r.val("WWW").or(r.val("_URL")));
        let notes: Vec<String> = r.all("NOTE").map(|n| ctx.note_text(n)).chain(r.val("TEXT")).collect();
        set(&mut row, "notes", Some(notes.join("\n\n")));
        let sid = tx.insert("source", row)?;
        ctx.sources.insert(id.clone(), sid);
        ctx.report.sources += 1;
    }

    // people
    let mut people: HashMap<String, i64> = HashMap::new();
    let mut pedi: HashMap<(String, String), &'static str> = HashMap::new();
    let mut photos: Vec<(i64, Node)> = vec![];
    for r in roots.iter().filter(|r| r.tag == "INDI") {
        let Some(xref) = &r.xref else { continue };
        let mut row = Row::new();
        let names: Vec<&Node> = r.all("NAME").collect();
        if let Some(n) = names.first() {
            let (g, s, suf) = parse_name(n);
            set(&mut row, "given", g);
            set(&mut row, "surname", s);
            set(&mut row, "suffix", suf);
            set(&mut row, "prefix", n.val("NPFX"));
            set(&mut row, "nickname", n.val("NICK"));
        }
        let sex = match r.val("SEX").as_deref().map(|s| s.to_uppercase()) {
            Some(s) if s.starts_with('M') => "male",
            Some(s) if s.starts_with('F') => "female",
            Some(s) if s.starts_with('X') => "other",
            _ => "unknown",
        };
        row.insert("sex".into(), J::from(sex));
        let ev = |tags: &[&str]| tags.iter().find_map(|t| r.first(t));
        if let Some(b) = ev(&["BIRT"]) {
            set(&mut row, "birth_date", date_of(b));
            set(&mut row, "birth_place", b.val("PLAC"));
        }
        if let Some(b) = ev(&["CHR", "BAPM"]) {
            set(&mut row, "baptism_date", date_of(b));
            set(&mut row, "baptism_place", b.val("PLAC"));
        }
        if let Some(d) = ev(&["DEAT"]) {
            set(&mut row, "death_date", date_of(d));
            set(&mut row, "death_place", d.val("PLAC"));
            set(&mut row, "cause_of_death", d.val("CAUS"));
            if date_of(d).is_none() && d.val("PLAC").is_none() {
                row.insert("living".into(), J::from("no")); // "1 DEAT Y": died, date not known
            }
        }
        if let Some(b) = ev(&["BURI", "CREM"]) {
            set(&mut row, "burial_date", date_of(b));
            set(&mut row, "burial_place", b.val("PLAC"));
        }
        if let Some(o) = r.first("OCCU") {
            set(&mut row, "occupation", Some(o.value.clone()));
        }
        let story: Vec<String> = r.all("NOTE").chain(r.all("SNOTE")).map(|n| ctx.note_text(n)).filter(|s| !s.trim().is_empty()).collect();
        set(&mut row, "biography", Some(story.join("\n\n")));
        set(&mut row, "summary", r.val("_SUMMARY"));
        let pid = add_person(tx, row)?;
        people.insert(xref.clone(), pid);
        ctx.report.people += 1;

        // other names
        for (i, n) in names.iter().enumerate().skip(1) {
            let (g, s, _) = parse_name(n);
            let kind = match n.val("TYPE").unwrap_or_default().to_lowercase().as_str() {
                "married" => "married",
                "birth" | "maiden" => "birth",
                "aka" | "nickname" => "alias",
                "religious" => "religious",
                _ => "other",
            };
            if kind == "birth" && s.is_some() {
                tx.update("person", pid, json!({"birth_surname": s}).as_object().unwrap().clone())?;
            }
            let _ = i;
            tx.insert("person_name", json!({"person_id": pid, "kind": kind, "given": g, "surname": s}).as_object().unwrap().clone())?;
        }
        // events
        let mut occu_seen = false;
        let mut extra = String::new();
        for c in &r.children {
            if c.tag == "OCCU" && !occu_seen {
                occu_seen = true;
                continue;
            }
            if let Some((kind, title)) = event_kind(&c.tag) {
                let mut e = Row::new();
                e.insert("person_id".into(), J::from(pid));
                let kind = c.val("_KIND").filter(|k| ["education", "work", "residence", "migration", "military", "religion", "medical", "award", "custom"].contains(&k.as_str())).unwrap_or(kind.to_string());
                e.insert("kind".into(), J::from(kind));
                let t = c.val("TYPE").map(|t| if c.value.trim().is_empty() { t } else { format!("{t}: {}", c.value.trim()) });
                set(&mut e, "title", t.or_else(|| Some(if c.value.trim().is_empty() || c.value.trim() == "Y" { title.to_string() } else { c.value.trim().to_string() })));
                set(&mut e, "date", date_of(c));
                set(&mut e, "place", c.val("PLAC").or_else(|| c.first("ADDR").map(|a| a.value.clone())));
                let d: Vec<String> = c.all("NOTE").map(|n| ctx.note_text(n)).collect();
                set(&mut e, "description", Some(d.join("\n")));
                crate::family::add_row(tx, "event", e)?;
                continue;
            }
            match c.tag.as_str() {
                "FAMC" => {
                    if let Some(p) = c.val("PEDI") {
                        pedi.insert((xref.clone(), x(&c.value)), kind_from_pedi(&p));
                    }
                }
                "SOUR" => {
                    if let Some(sid) = ctx.sources.get(&x(&c.value)) {
                        let mut ci = Row::new();
                        ci.insert("source_id".into(), J::from(*sid));
                        ci.insert("target_table".into(), J::from("person"));
                        ci.insert("target_id".into(), J::from(pid));
                        set(&mut ci, "detail", c.val("PAGE"));
                        if let Some(q) = c.val("QUAY").and_then(|q| q.parse::<i64>().ok()) {
                            ci.insert("quality".into(), J::from(q));
                        }
                        tx.insert("citation", ci)?;
                    }
                }
                "OBJE" | "_PHOTO" => photos.push((pid, c.clone())),
                t if INDI_HANDLED.contains(&t) => {}
                _ => c.write_lines(1, &mut extra),
            }
        }
        if !extra.is_empty() {
            ctx.report.kept += extra.lines().filter(|l| l.starts_with("1 ")).count();
            tx.insert("gedcom_extra", json!({"target_table": "person", "target_id": pid, "lines": extra}).as_object().unwrap().clone())?;
        }
    }

    // families
    for r in roots.iter().filter(|r| r.tag == "FAM") {
        let fx = r.xref.clone().unwrap_or_default();
        let husb = r.val("HUSB").and_then(|v| people.get(&x(&v)).copied());
        let wife = r.val("WIFE").and_then(|v| people.get(&x(&v)).copied());
        let children: Vec<&Node> = r.all("CHIL").collect();
        if husb.is_none() && wife.is_none() {
            if !children.is_empty() {
                ctx.report.warnings.push(format!("Family {fx} has children but no parents; its children were added without parents."));
            }
            continue;
        }
        // parents recorded together without a partnership (written by this app)
        if r.first("_NOPART").is_some() {
            ctx.report.families += 1;
            for ch in &children {
                let Some(cid) = people.get(&x(&ch.value)).copied() else { continue };
                let base = pedi.get(&(x(&ch.value), fx.clone())).copied().unwrap_or("biological");
                for (parent, rel) in [(husb, ch.val("_FREL")), (wife, ch.val("_MREL"))] {
                    let Some(parent) = parent else { continue };
                    let Some(kind) = rel.map(|r| kind_from_rel(&r)).unwrap_or(Some(base)) else { continue };
                    if let Err(e) = add_parent_link(tx, parent, cid, kind, None) {
                        ctx.report.warnings.push(format!("Family {fx}: {}", e.0));
                    }
                }
            }
            continue;
        }
        let mut row = Row::new();
        let kind = if let Some(k) = r.val("_KIND") {
            k
        } else if r.first("MARR").is_some() {
            "married".into()
        } else if r.first("ENGA").is_some() {
            "engaged".into()
        } else {
            "other".into()
        };
        row.insert("kind".into(), J::from(if ["married", "partners", "engaged", "other"].contains(&kind.as_str()) { kind.as_str() } else { "other" }));
        if let Some(m) = r.first("MARR").or(r.first("ENGA")) {
            set(&mut row, "start_date", date_of(m));
            set(&mut row, "start_place", m.val("PLAC"));
        } else if let Some(s) = r.first("_START") {
            set(&mut row, "start_date", date_of(s));
            set(&mut row, "start_place", s.val("PLAC"));
        }
        if let Some(d) = r.first("DIV").or(r.first("ANUL")) {
            row.insert("end_reason".into(), J::from("divorced"));
            set(&mut row, "end_date", date_of(d));
        }
        if let Some(e) = r.first("_ENDED") {
            let reason = e.value.trim().to_lowercase();
            row.insert("end_reason".into(), J::from(if ["separated", "divorced", "widowed", "other"].contains(&reason.as_str()) { reason.as_str() } else { "other" }));
            set(&mut row, "end_date", date_of(e));
        }
        let notes: Vec<String> = r.all("NOTE").map(|n| ctx.note_text(n)).collect();
        set(&mut row, "notes", Some(notes.join("\n\n")));
        let pid = match add_partnership(tx, husb, wife, row) {
            Ok(p) => p,
            Err(e) => {
                ctx.report.warnings.push(format!("Family {fx}: {}", e.0));
                continue;
            }
        };
        ctx.report.families += 1;
        for ch in children {
            let Some(cid) = people.get(&x(&ch.value)).copied() else { continue };
            let base = pedi.get(&(x(&ch.value), fx.clone())).copied().unwrap_or("biological");
            for (parent, rel) in [(husb, ch.val("_FREL")), (wife, ch.val("_MREL"))] {
                let Some(parent) = parent else { continue };
                let Some(kind) = rel.map(|r| kind_from_rel(&r)).unwrap_or(Some(base)) else { continue };
                if let Err(e) = add_parent_link(tx, parent, cid, kind, Some(pid)) {
                    ctx.report.warnings.push(format!("Family {fx}: {}", e.0));
                }
            }
        }
        let mut extra = String::new();
        for c in &r.children {
            if !["HUSB", "WIFE", "CHIL", "MARR", "ENGA", "DIV", "ANUL", "NOTE", "_KIND", "_ENDED", "_START"].contains(&c.tag.as_str()) {
                c.write_lines(1, &mut extra);
            }
        }
        if !extra.is_empty() {
            ctx.report.kept += extra.lines().filter(|l| l.starts_with("1 ")).count();
            tx.insert("gedcom_extra", json!({"target_table": "partnership", "target_id": pid, "lines": extra}).as_object().unwrap().clone())?;
        }
    }

    // photos and documents last (they need the people)
    for (pid, o) in photos {
        let obj = if o.value.trim().starts_with('@') { ctx.objects.get(&x(&o.value)).cloned().unwrap_or_default() } else { o };
        let files: Vec<(String, Option<String>)> = obj
            .all("FILE")
            .map(|f| (f.value.clone(), f.val("TITL").or(obj.val("TITL")).or(f.first("FORM").and_then(|ff| ff.val("TITL")))))
            .collect();
        for (file, title) in files {
            match ctx.find_file(&file) {
                Some(path) => {
                    let r = media::import(tx, dir, &[path.to_string_lossy().to_string()], Some(pid))?;
                    for id in &r.added {
                        if let Some(t) = &title {
                            tx.update("media", *id, json!({"caption": t}).as_object().unwrap().clone())?;
                        }
                    }
                    ctx.report.media += r.added.len();
                    ctx.report.warnings.extend(r.skipped);
                }
                None => ctx.report.media_missing.push(file.trim().to_string()),
            }
        }
    }
    Ok(())
}

/// Import a GEDCOM file (or .gdz) into `conn`, an empty tree kept in `dir`.
pub fn import_file(conn: &mut Connection, dir: &Path, path: &Path) -> R<ImportReport> {
    let mut report = ImportReport::default();
    let is_zip = std::fs::File::open(path).and_then(|mut f| {
        let mut sig = [0u8; 4];
        f.read_exact(&mut sig).map(|_| sig == [0x50, 0x4B, 0x03, 0x04])
    });
    let (bytes, base, tmp) = if is_zip.unwrap_or(false) {
        let tmp = dir.join("import-tmp");
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp)?;
        let mut zip = zip::ZipArchive::new(std::fs::File::open(path)?)?;
        let mut ged: Option<Vec<u8>> = None;
        for i in 0..zip.len() {
            let mut f = zip.by_index(i)?;
            let Some(name) = f.enclosed_name() else { continue }; // refuses paths that escape
            if f.is_dir() {
                continue;
            }
            let mut buf = vec![];
            f.read_to_end(&mut buf)?;
            if name.extension().map(|e| e.eq_ignore_ascii_case("ged")).unwrap_or(false) && ged.is_none() {
                ged = Some(buf);
            } else {
                let out = tmp.join(&name);
                if let Some(p) = out.parent() {
                    std::fs::create_dir_all(p)?;
                }
                std::fs::write(out, buf)?;
            }
        }
        (ged.ok_or_else(|| AppError("The .gdz file has no GEDCOM (.ged) file inside.".into()))?, tmp.clone(), Some(tmp))
    } else {
        (std::fs::read(path)?, path.parent().map(Path::to_path_buf).unwrap_or_default(), None)
    };
    let (text, enc) = decode(&bytes);
    report.encoding = enc.into();
    let (roots, warnings) = parse(&text);
    report.warnings.extend(warnings);
    let head = roots.iter().find(|r| r.tag == "HEAD");
    if head.is_none() && !roots.iter().any(|r| r.tag == "INDI") {
        return crate::error::fail("This doesn't look like a GEDCOM file (no header and no people).");
    }
    report.version = head.and_then(|h| h.first("GEDC")).and_then(|g| g.val("VERS")).unwrap_or_else(|| "unknown".into());
    report.source = head.and_then(|h| h.first("SOUR")).map(|s| s.val("NAME").unwrap_or_else(|| s.value.clone())).unwrap_or_default();
    let mut ctx = Ctx { notes: HashMap::new(), objects: HashMap::new(), sources: HashMap::new(), report: &mut report, base };
    let mut tx = Tx::begin_unjournaled(conn)?;
    let result = import_records(&mut tx, dir, &roots, &mut ctx);
    if let Some(t) = tmp {
        let _ = std::fs::remove_dir_all(t);
    }
    result?;
    tx.commit()?;
    Ok(report)
}

// ---------------------------------------------------------------- export

#[derive(Deserialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Privacy {
    /// everyone in full
    None,
    /// living people: name only
    Details,
    /// living people: "Private"
    Names,
}

#[derive(Deserialize, Debug, Clone, Copy, PartialEq)]
pub enum Version {
    #[serde(rename = "5.5.1")]
    V551,
    #[serde(rename = "7.0")]
    V7,
}

#[derive(Serialize, Debug, Default)]
pub struct ExportReport {
    pub people: usize,
    pub families: usize,
    pub media: usize,
    pub private: usize,
    pub path: String,
}

struct W {
    out: String,
    v7: bool,
}

impl W {
    /// A text value: newlines become CONT, a leading @ is escaped as @@.
    fn line(&mut self, level: usize, tag: &str, value: &str) {
        let value = if value.starts_with('@') { format!("@{value}") } else { value.to_string() };
        let mut parts = value.split('\n');
        let first = parts.next().unwrap_or("");
        self.chunk(level, tag, first);
        for p in parts {
            self.chunk(level + 1, "CONT", p);
        }
    }

    fn chunk(&mut self, level: usize, tag: &str, value: &str) {
        // 5.5.1 lines are limited to 255 characters: split long values with CONC
        let limit = 200;
        if self.v7 || value.chars().count() <= limit {
            self.raw(level, tag, value);
            return;
        }
        let chars: Vec<char> = value.chars().collect();
        let mut first = true;
        for c in chars.chunks(limit) {
            let s: String = c.iter().collect();
            if first {
                self.raw(level, tag, &s);
                first = false;
            } else {
                self.raw(level + 1, "CONC", &s);
            }
        }
    }

    fn raw(&mut self, level: usize, tag: &str, value: &str) {
        if value.is_empty() {
            self.out.push_str(&format!("{level} {tag}\n"));
        } else {
            self.out.push_str(&format!("{level} {tag} {value}\n"));
        }
    }

    fn date(&mut self, level: usize, text: Option<&str>) {
        let Some(t) = text.filter(|t| !t.trim().is_empty()) else { return };
        match dates::parse(t) {
            Some(d) if d.qual != dates::Qual::Text => self.line(level, "DATE", &d.gedcom()),
            _ if self.v7 => {
                self.raw(level, "DATE", "");
                self.line(level + 1, "PHRASE", t);
            }
            _ => self.line(level, "DATE", &format!("({})", t.replace(['(', ')'], ""))),
        }
    }

    fn event(&mut self, tag: &str, date: Option<&str>, place: Option<&str>, extra: &[(&str, Option<&str>)]) {
        if date.is_none() && place.is_none() && extra.iter().all(|(_, v)| v.is_none()) {
            return;
        }
        self.raw(1, tag, "");
        self.date(2, date);
        if let Some(p) = place {
            self.line(2, "PLAC", p);
        }
        for (t, v) in extra {
            if let Some(v) = v {
                self.line(2, t, v);
            }
        }
    }
}

fn s<'a>(r: &'a Row, k: &str) -> Option<&'a str> {
    r.get(k).and_then(|v| v.as_str()).filter(|v| !v.trim().is_empty())
}

fn n(r: &Row, k: &str) -> Option<i64> {
    r.get(k).and_then(|v| v.as_i64())
}

const EVENT_TAGS: &[(&str, &str)] = &[
    ("education", "EDUC"),
    ("work", "EVEN"),
    ("residence", "RESI"),
    ("migration", "IMMI"),
    ("military", "_MILT"),
    ("religion", "RELI"),
    ("medical", "EVEN"),
    ("award", "EVEN"),
    ("custom", "EVEN"),
];

struct Fam {
    xref: String,
    husb: Option<i64>,
    wife: Option<i64>,
    p: Option<Row>,
    /// child -> parent -> kind
    children: BTreeMap<i64, BTreeMap<i64, String>>,
}

/// Write the open tree as GEDCOM. For 5.5.1, `out` is the .ged path and media are copied to a
/// folder "<name> media" next to it; for 7.0, `out` is a .gdz zip with the media inside.
pub fn export(conn: &Connection, dir: &Path, out: &Path, version: Version, privacy: Privacy) -> R<ExportReport> {
    let v7 = version == Version::V7;
    let mut w = W { out: String::new(), v7 };
    let mut report = ExportReport { path: out.to_string_lossy().into(), ..Default::default() };
    let year = current_year();

    let people = query_rows(conn, "SELECT * FROM person ORDER BY id", [])?;
    let partnerships = query_rows(conn, "SELECT * FROM partnership ORDER BY id", [])?;
    let links = query_rows(conn, "SELECT * FROM parent_child ORDER BY id", [])?;
    let names = query_rows(conn, "SELECT * FROM person_name ORDER BY id", [])?;
    let events = query_rows(conn, "SELECT * FROM event ORDER BY date_sort IS NULL, date_sort, id", [])?;
    let sources = query_rows(conn, "SELECT * FROM source ORDER BY id", [])?;
    let citations = query_rows(conn, "SELECT * FROM citation WHERE target_table = 'person' ORDER BY id", [])?;
    let extras = query_rows(conn, "SELECT * FROM gedcom_extra ORDER BY id", [])?;
    let media_rows = query_rows(conn, "SELECT l.person_id, m.* FROM media_link l JOIN media m ON m.id = l.media_id WHERE l.person_id IS NOT NULL ORDER BY l.person_id, l.ord, l.id", [])?;

    let living: HashMap<i64, bool> = people.iter().map(|p| (n(p, "id").unwrap(), privacy != Privacy::None && is_living(p, year))).collect();
    let sex: HashMap<i64, String> = people.iter().map(|p| (n(p, "id").unwrap(), s(p, "sex").unwrap_or("unknown").to_string())).collect();

    // families: one per partnership, plus one per set of parents recorded without a partnership
    let mut fams: Vec<Fam> = vec![];
    let mut fam_of_partnership: HashMap<i64, usize> = HashMap::new();
    let order = |a: Option<i64>, b: Option<i64>| -> (Option<i64>, Option<i64>) {
        let sx = |p: Option<i64>| p.and_then(|p| sex.get(&p).cloned()).unwrap_or_default();
        if sx(a) == "female" || sx(b) == "male" {
            (b, a)
        } else {
            (a, b)
        }
    };
    for p in &partnerships {
        let (h, wf) = order(n(p, "a"), n(p, "b"));
        fam_of_partnership.insert(n(p, "id").unwrap(), fams.len());
        fams.push(Fam { xref: format!("F{}", fams.len() + 1), husb: h, wife: wf, p: Some(p.clone()), children: BTreeMap::new() });
    }
    let mut loose: BTreeMap<i64, BTreeMap<i64, String>> = BTreeMap::new();
    for l in &links {
        let (parent, child, kind) = (n(l, "parent_id").unwrap(), n(l, "child_id").unwrap(), s(l, "kind").unwrap_or("biological").to_string());
        match n(l, "partnership_id").and_then(|p| fam_of_partnership.get(&p)) {
            Some(&i) => {
                fams[i].children.entry(child).or_default().insert(parent, kind);
            }
            None => {
                loose.entry(child).or_default().insert(parent, kind);
            }
        }
    }
    let mut fam_of_set: HashMap<Vec<i64>, usize> = HashMap::new();
    for (child, parents) in loose {
        let key: Vec<i64> = parents.keys().copied().collect();
        // more than two loose parents: one family per parent
        let groups: Vec<Vec<i64>> = if key.len() <= 2 { vec![key] } else { key.iter().map(|p| vec![*p]).collect() };
        for g in groups {
            let i = *fam_of_set.entry(g.clone()).or_insert_with(|| {
                let (h, wf) = order(g.first().copied(), g.get(1).copied());
                fams.push(Fam { xref: format!("F{}", fams.len() + 1), husb: h, wife: wf, p: None, children: BTreeMap::new() });
                fams.len() - 1
            });
            for p in &g {
                fams[i].children.entry(child).or_default().insert(*p, parents[p].clone());
            }
        }
    }

    // header
    w.raw(0, "HEAD", "");
    w.raw(1, "GEDC", "");
    w.raw(2, "VERS", if v7 { "7.0" } else { "5.5.1" });
    if !v7 {
        w.raw(2, "FORM", "LINEAGE-LINKED");
        w.raw(1, "CHAR", "UTF-8");
    }
    w.raw(1, "SOUR", "FAMILY-TREE");
    w.raw(2, "NAME", "Family Tree");
    w.raw(2, "VERS", env!("CARGO_PKG_VERSION"));
    if let Some(name) = crate::db::meta_get(conn, "name")? {
        w.line(1, "_TREE", &name);
    }

    // media files to copy
    let mut media_out: Vec<(PathBuf, String)> = vec![];
    let mut media_name: HashMap<i64, String> = HashMap::new();
    let mut used_names: HashMap<String, usize> = HashMap::new();
    let mut media_file = |m: &Row| -> R<String> {
        let id = n(m, "id").unwrap();
        if let Some(nm) = media_name.get(&id) {
            return Ok(nm.clone());
        }
        let src = media::file_path(conn, dir, id)?;
        let orig = s(m, "file_name").unwrap_or("file").replace(['/', '\\', ':'], "_");
        let count = used_names.entry(orig.to_lowercase()).or_insert(0);
        *count += 1;
        let name = if *count == 1 {
            orig
        } else {
            let p = Path::new(&orig);
            format!("{} ({}){}", p.file_stem().unwrap_or_default().to_string_lossy(), count, p.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default())
        };
        media_out.push((src, name.clone()));
        media_name.insert(id, name.clone());
        Ok(name)
    };
    let folder = if v7 {
        "media".to_string()
    } else {
        format!("{} media", out.file_stem().unwrap_or_default().to_string_lossy())
    };
    let mut obje_records: Vec<(String, String, Option<String>, String)> = vec![]; // xref, path, title, form

    // people
    for p in &people {
        let id = n(p, "id").unwrap();
        let private = living[&id];
        w.raw(0, &format!("@I{id}@ INDI"), "");
        if private {
            report.private += 1;
            if privacy == Privacy::Names {
                w.raw(1, "NAME", "Private //");
            } else {
                w.line(1, "NAME", &format!("{} /{}/", s(p, "given").unwrap_or(""), s(p, "surname").unwrap_or("")).trim().to_string());
            }
        } else {
            let given = [s(p, "given"), s(p, "middle")].into_iter().flatten().collect::<Vec<_>>().join(" ");
            let full = format!("{given} /{}/ {}", s(p, "surname").unwrap_or(""), s(p, "suffix").unwrap_or(""));
            w.line(1, "NAME", full.trim());
            if !given.is_empty() {
                w.line(2, "GIVN", &given);
            }
            if let Some(v) = s(p, "surname") {
                w.line(2, "SURN", v);
            }
            if let Some(v) = s(p, "prefix") {
                w.line(2, "NPFX", v);
            }
            if let Some(v) = s(p, "suffix") {
                w.line(2, "NSFX", v);
            }
            if let Some(v) = s(p, "nickname") {
                w.line(2, "NICK", v);
            }
            if let (Some(bs), sur) = (s(p, "birth_surname"), s(p, "surname")) {
                if Some(bs) != sur {
                    w.line(1, "NAME", &format!("{} /{bs}/", s(p, "given").unwrap_or("")).trim().to_string());
                    w.raw(2, "TYPE", if v7 { "BIRTH" } else { "birth" });
                }
            }
            for nm in names.iter().filter(|x| n(x, "person_id") == Some(id)) {
                w.line(1, "NAME", &format!("{} /{}/", s(nm, "given").unwrap_or(""), s(nm, "surname").unwrap_or("")).trim().to_string());
                let t = match s(nm, "kind").unwrap_or("other") {
                    "married" => "married",
                    "birth" => "birth",
                    "alias" => "aka",
                    _ => "other",
                };
                if v7 {
                    w.raw(2, "TYPE", &t.to_uppercase());
                } else {
                    w.raw(2, "TYPE", t);
                }
            }
        }
        let sx = match s(p, "sex") {
            Some("male") => "M",
            Some("female") => "F",
            Some("other") => "X",
            _ => "U",
        };
        if !private || privacy == Privacy::Details {
            w.raw(1, "SEX", sx);
        }
        if !private {
            w.event("BIRT", s(p, "birth_date"), s(p, "birth_place"), &[]);
            w.event(if v7 { "BAPM" } else { "CHR" }, s(p, "baptism_date"), s(p, "baptism_place"), &[]);
            let died = s(p, "death_date").is_some() || s(p, "death_place").is_some() || s(p, "cause_of_death").is_some();
            if died {
                w.event("DEAT", s(p, "death_date"), s(p, "death_place"), &[("CAUS", s(p, "cause_of_death"))]);
            } else if s(p, "living") == Some("no") {
                w.raw(1, "DEAT", "Y");
            }
            w.event("BURI", s(p, "burial_date"), s(p, "burial_place"), &[]);
            if let Some(o) = s(p, "occupation") {
                w.line(1, "OCCU", o);
            }
            for e in events.iter().filter(|e| n(e, "person_id") == Some(id)) {
                let kind = s(e, "kind").unwrap_or("custom");
                let tag = EVENT_TAGS.iter().find(|(k, _)| *k == kind).map(|(_, t)| *t).unwrap_or("EVEN");
                let title = s(e, "title").unwrap_or("");
                match tag {
                    "RELI" | "EDUC" => w.line(1, tag, title),
                    "EVEN" => {
                        w.raw(1, "EVEN", "");
                        w.line(2, "TYPE", if title.is_empty() { kind } else { title });
                    }
                    _ => {
                        w.raw(1, tag, "");
                        if !title.is_empty() {
                            w.line(2, "TYPE", title);
                        }
                    }
                }
                w.date(2, s(e, "date"));
                if let Some(pl) = s(e, "place") {
                    w.line(2, "PLAC", pl);
                }
                if let Some(d) = s(e, "description") {
                    w.line(2, "NOTE", d);
                }
                w.raw(2, "_KIND", kind);
            }
            if let Some(b) = s(p, "biography") {
                w.line(1, "NOTE", b);
            }
            if let Some(sm) = s(p, "summary") {
                w.line(1, "_SUMMARY", sm);
            }
            if let Some(nt) = s(p, "notes") {
                w.line(1, "NOTE", nt);
            }
            for c in citations.iter().filter(|c| n(c, "target_id") == Some(id)) {
                w.raw(1, "SOUR", &format!("@S{}@", n(c, "source_id").unwrap()));
                if let Some(d) = s(c, "detail") {
                    w.line(2, "PAGE", d);
                }
                if let Some(q) = n(c, "quality") {
                    w.raw(2, "QUAY", &q.to_string());
                }
            }
            for m in media_rows.iter().filter(|m| n(m, "person_id") == Some(id)) {
                let name = media_file(m)?;
                let path = format!("{folder}/{name}");
                let ext = Path::new(&name).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
                if v7 {
                    let ox = format!("O{}", n(m, "id").unwrap());
                    w.raw(1, "OBJE", &format!("@{ox}@"));
                    if !obje_records.iter().any(|o| o.0 == ox) {
                        obje_records.push((ox, path, s(m, "caption").map(String::from), s(m, "mime").unwrap_or("application/octet-stream").to_string()));
                    }
                } else {
                    w.raw(1, "OBJE", "");
                    w.line(2, "FILE", &path);
                    w.raw(3, "FORM", if ext == "jpg" { "jpeg" } else { &ext });
                    if let Some(t) = s(m, "caption") {
                        w.line(3, "TITL", t);
                    }
                    if n(p, "portrait_media") == n(m, "id") {
                        w.raw(2, "_PRIM", "Y");
                    }
                }
            }
            for x in extras.iter().filter(|x| s(x, "target_table") == Some("person") && n(x, "target_id") == Some(id)) {
                w.out.push_str(s(x, "lines").unwrap_or(""));
            }
        }
        for f in fams.iter().filter(|f| f.children.contains_key(&id)) {
            w.raw(1, "FAMC", &format!("@{}@", f.xref));
            let kinds: Vec<&String> = f.children[&id].values().collect();
            if kinds.iter().all(|k| *k == kinds[0]) {
                let pedi = match kinds[0].as_str() {
                    "adoptive" => Some("adopted"),
                    "foster" => Some("foster"),
                    "biological" => Some("birth"),
                    _ => None,
                };
                if let Some(pd) = pedi {
                    w.raw(2, "PEDI", &if v7 { pd.to_uppercase() } else { pd.to_string() });
                }
            }
        }
        for f in fams.iter().filter(|f| f.husb == Some(id) || f.wife == Some(id)) {
            w.raw(1, "FAMS", &format!("@{}@", f.xref));
        }
        report.people += 1;
    }

    // families
    let rel = |k: &str| match k {
        "adoptive" => "Adopted",
        "step" => "Step",
        "foster" => "Foster",
        "guardian" => "Guardian",
        _ => "Natural",
    };
    for f in &fams {
        w.raw(0, &format!("@{}@ FAM", f.xref), "");
        if let Some(h) = f.husb {
            w.raw(1, "HUSB", &format!("@I{h}@"));
        }
        if let Some(wf) = f.wife {
            w.raw(1, "WIFE", &format!("@I{wf}@"));
        }
        let private = f.husb.map(|p| living[&p]).unwrap_or(false) || f.wife.map(|p| living[&p]).unwrap_or(false);
        if let Some(p) = &f.p {
            let kind = s(p, "kind").unwrap_or("married");
            if !private {
                match kind {
                    "married" => {
                        w.raw(1, "MARR", if s(p, "start_date").is_none() && s(p, "start_place").is_none() { "Y" } else { "" });
                        w.date(2, s(p, "start_date"));
                        if let Some(pl) = s(p, "start_place") {
                            w.line(2, "PLAC", pl);
                        }
                    }
                    "engaged" => w.event("ENGA", s(p, "start_date"), s(p, "start_place"), &[]),
                    _ => w.event("_START", s(p, "start_date"), s(p, "start_place"), &[]),
                }
                match s(p, "end_reason") {
                    Some("divorced") => {
                        w.raw(1, "DIV", if s(p, "end_date").is_none() { "Y" } else { "" });
                        w.date(2, s(p, "end_date"));
                    }
                    Some(reason) => {
                        w.raw(1, "_ENDED", reason);
                        w.date(2, s(p, "end_date"));
                    }
                    None => {}
                }
                if let Some(nt) = s(p, "notes") {
                    w.line(1, "NOTE", nt);
                }
                for x in extras.iter().filter(|x| s(x, "target_table") == Some("partnership") && n(x, "target_id") == n(p, "id")) {
                    w.out.push_str(s(x, "lines").unwrap_or(""));
                }
            }
            if kind != "married" {
                w.raw(1, "_KIND", kind);
            }
        }
        if f.p.is_none() {
            w.raw(1, "_NOPART", "Y");
        }
        for (child, parents) in &f.children {
            w.raw(1, "CHIL", &format!("@I{child}@"));
            let uniform = parents.values().all(|k| k == parents.values().next().unwrap());
            let missing = [f.husb, f.wife].into_iter().flatten().any(|p| !parents.contains_key(&p));
            if !uniform || missing || parents.values().any(|k| k == "step" || k == "guardian") {
                for (tag, who) in [("_FREL", f.husb), ("_MREL", f.wife)] {
                    if let Some(h) = who {
                        w.raw(2, tag, parents.get(&h).map(|k| rel(k)).unwrap_or("None"));
                    }
                }
            }
        }
        report.families += 1;
    }

    // sources and media records
    for src in &sources {
        w.raw(0, &format!("@S{}@ SOUR", n(src, "id").unwrap()), "");
        if let Some(v) = s(src, "title") {
            w.line(1, "TITL", v);
        }
        if let Some(v) = s(src, "author") {
            w.line(1, "AUTH", v);
        }
        if let Some(v) = s(src, "publisher") {
            w.line(1, "PUBL", v);
        }
        let note = [s(src, "repository").map(|r| format!("Repository: {r}")), s(src, "url").map(String::from), s(src, "notes").map(String::from)]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join("\n");
        if !note.is_empty() {
            w.line(1, "NOTE", &note);
        }
    }
    for (xref, path, title, mime) in &obje_records {
        w.raw(0, &format!("@{xref}@ OBJE"), "");
        w.line(1, "FILE", path);
        w.raw(2, "FORM", mime);
        if let Some(t) = title {
            w.line(2, "TITL", t);
        }
    }
    w.raw(0, "TRLR", "");
    report.media = media_out.len();

    // write
    if v7 {
        let tmp = out.with_extension("gdz.part");
        let file = std::fs::File::create(&tmp)?;
        let mut zip = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        zip.start_file("gedcom.ged", opts)?;
        zip.write_all(w.out.as_bytes())?;
        for (src, name) in &media_out {
            if let Ok(bytes) = std::fs::read(src) {
                zip.start_file(format!("{folder}/{name}"), zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored))?;
                zip.write_all(&bytes)?;
            }
        }
        zip.finish()?;
        std::fs::rename(&tmp, out)?;
    } else {
        std::fs::write(out, w.out.as_bytes())?;
        if !media_out.is_empty() {
            let mdir = out.parent().unwrap_or(Path::new(".")).join(&folder);
            std::fs::create_dir_all(&mdir)?;
            for (src, name) in &media_out {
                let _ = std::fs::copy(src, mdir.join(name));
            }
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIXTURE: &str = "0 HEAD
1 SOUR TestProgram
2 NAME Test Program
1 GEDC
2 VERS 5.5.1
2 FORM LINEAGE-LINKED
1 CHAR UTF-8
0 @I1@ INDI
1 NAME John Michael /Smith/ Jr
2 NICK Johnny
1 SEX M
1 BIRT
2 DATE ABT 1900
2 PLAC Kampala, Uganda
1 DEAT
2 DATE 12 MAR 1970
2 CAUS Old age
1 OCCU Carpenter
1 EDUC Makerere
2 DATE BET 1918 AND 1921
1 NOTE John was a carpenter who
2 CONC  built churches.
2 CONT He loved music.
1 _CUSTOM something kept
2 _SUB detail
1 FAMS @F1@
0 @I2@ INDI
1 NAME Mary /Jones/
1 NAME Mary /Smith/
2 TYPE married
1 SEX F
1 FAMS @F1@
0 @I3@ INDI
1 NAME Peter /Smith/
1 SEX M
1 FAMC @F1@
2 PEDI adopted
0 @I4@ INDI
1 NAME Anne /Smith/
1 SEX F
1 FAMC @F1@
0 @I5@ INDI
1 NAME Orphan /Child/
1 FAMC @F2@
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 MARR
2 DATE 1925
1 CHIL @I3@
1 CHIL @I4@
2 _FREL Step
2 _MREL Natural
0 @F2@ FAM
1 CHIL @I5@
0 @S1@ SOUR
1 TITL Parish register
0 TRLR
";

    fn import_text(text: &[u8]) -> (Connection, ImportReport, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("in.ged");
        std::fs::write(&f, text).unwrap();
        let mut c = crate::db::open_memory();
        let r = import_file(&mut c, dir.path(), &f).unwrap();
        (c, r, dir)
    }

    fn get(c: &Connection, sql: &str) -> String {
        c.query_row(sql, [], |r| r.get::<_, Option<String>>(0)).unwrap().unwrap_or_default()
    }

    #[test]
    fn imports_551_fixture() {
        let (c, r, _d) = import_text(FIXTURE.as_bytes());
        assert_eq!((r.people, r.families, r.sources), (5, 1, 1));
        assert_eq!(r.version, "5.5.1");
        assert!(r.warnings.iter().any(|w| w.contains("F2")), "{:?}", r.warnings);
        assert_eq!(get(&c, "SELECT given || '|' || surname || '|' || suffix || '|' || nickname FROM person WHERE id = 1"), "John Michael|Smith|Jr|Johnny");
        assert_eq!(get(&c, "SELECT birth_date FROM person WHERE id = 1"), "c. 1900");
        assert_eq!(get(&c, "SELECT death_date || '|' || cause_of_death FROM person WHERE id = 1"), "12 Mar 1970|Old age");
        assert_eq!(get(&c, "SELECT biography FROM person WHERE id = 1"), "John was a carpenter who built churches.\nHe loved music.");
        assert_eq!(get(&c, "SELECT date FROM event WHERE person_id = 1"), "between 1918 and 1921");
        assert_eq!(get(&c, "SELECT kind FROM parent_child WHERE child_id = 3 AND parent_id = 1"), "adoptive");
        assert_eq!(get(&c, "SELECT kind FROM parent_child WHERE child_id = 4 AND parent_id = 1"), "step");
        assert_eq!(get(&c, "SELECT kind FROM parent_child WHERE child_id = 4 AND parent_id = 2"), "biological");
        assert_eq!(get(&c, "SELECT kind || start_date FROM partnership"), "married1925");
        assert_eq!(get(&c, "SELECT kind || surname FROM person_name"), "marriedSmith");
        assert!(get(&c, "SELECT lines FROM gedcom_extra").contains("1 _CUSTOM something kept\n2 _SUB detail"));
        assert_eq!(r.kept, 1);
    }

    #[test]
    fn decodes_ansel_and_windows_1252() {
        let mut bytes = b"0 HEAD\n1 CHAR ANSEL\n0 @I1@ INDI\n1 NAME Jos".to_vec();
        bytes.extend([0xE2, b'e', b' ', b'/', b'M', 0xE8, b'u', b'l', b'l', b'e', b'r', b'/', b'\n']);
        bytes.extend(b"0 TRLR\n");
        let (c, r, _d) = import_text(&bytes);
        assert_eq!(r.encoding, "ANSEL");
        assert_eq!(get(&c, "SELECT given || ' ' || surname FROM person"), "José Müller");
        let mut win = b"0 HEAD\n1 CHAR ANSI\n0 @I1@ INDI\n1 NAME Ren".to_vec();
        win.extend([0xE9, b' ', b'/', b'D', b'u', b'/', b'\n']);
        let (c, r, _d) = import_text(&win);
        assert_eq!(r.encoding, "Windows-1252");
        assert_eq!(get(&c, "SELECT given FROM person"), "René");
    }

    fn summary(c: &Connection) -> (Vec<String>, Vec<String>, Vec<String>) {
        let name = |id: i64| get(c, &format!("SELECT coalesce(given,'') || ' ' || coalesce(surname,'') FROM person WHERE id = {id}"));
        let mut people: Vec<String> = query_rows(c, "SELECT * FROM person", [])
            .unwrap()
            .iter()
            .map(|p| format!("{} {} b={:?} d={:?} {}", s(p, "given").unwrap_or(""), s(p, "surname").unwrap_or(""), s(p, "birth_date"), s(p, "death_date"), s(p, "sex").unwrap()))
            .collect();
        people.sort();
        let mut links: Vec<String> = query_rows(c, "SELECT * FROM parent_child", [])
            .unwrap()
            .iter()
            .map(|l| format!("{} -> {} {} {}", name(n(l, "parent_id").unwrap()), name(n(l, "child_id").unwrap()), s(l, "kind").unwrap(), n(l, "partnership_id").is_some()))
            .collect();
        links.sort();
        let mut ps: Vec<String> = query_rows(c, "SELECT * FROM partnership", [])
            .unwrap()
            .iter()
            .map(|p| {
                let mut pair = [n(p, "a").map(name).unwrap_or_default(), n(p, "b").map(name).unwrap_or_default()];
                pair.sort();
                format!("{pair:?} {} {:?} {:?} {:?}", s(p, "kind").unwrap(), s(p, "start_date"), s(p, "end_date"), s(p, "end_reason"))
            })
            .collect();
        ps.sort();
        (people, links, ps)
    }

    #[test]
    fn round_trip_551_and_7_keeps_the_sample_family() {
        let mut c = crate::db::open_memory();
        crate::sample::build(&mut c).unwrap();
        let before = summary(&c);
        for (version, file) in [(Version::V551, "out.ged"), (Version::V7, "out.gdz")] {
            let tree = tempfile::tempdir().unwrap();
            let outdir = tempfile::tempdir().unwrap();
            let out = outdir.path().join(file);
            let rep = export(&c, tree.path(), &out, version, Privacy::None).unwrap();
            assert_eq!(rep.people, 38);
            let mut c2 = crate::db::open_memory();
            let dir2 = tempfile::tempdir().unwrap();
            let r = import_file(&mut c2, dir2.path(), &out).unwrap();
            assert!(r.warnings.is_empty(), "{version:?}: {:?}", r.warnings);
            let after = summary(&c2);
            assert_eq!(before.0, after.0, "{version:?} people");
            assert_eq!(before.1, after.1, "{version:?} parent links");
            assert_eq!(before.2, after.2, "{version:?} partnerships");
            assert_eq!(get(&c2, "SELECT biography FROM person WHERE given = 'Joseph'"), get(&c, "SELECT biography FROM person WHERE given = 'Joseph'"));
        }
    }

    #[test]
    fn privacy_hides_living_people() {
        let mut c = crate::db::open_memory();
        crate::sample::build(&mut c).unwrap();
        let d = tempfile::tempdir().unwrap();
        let out = d.path().join("p.ged");
        let r = export(&c, d.path(), &out, Version::V551, Privacy::Names).unwrap();
        let text = std::fs::read_to_string(&out).unwrap();
        assert!(r.private > 10);
        assert!(!text.contains("Aaron"), "living names hidden");
        assert!(text.contains("Joseph"), "deceased kept");
        assert!(text.contains("Rubaga Cathedral"), "deceased couple's marriage kept");
        let r = export(&c, d.path(), &out, Version::V551, Privacy::Details).unwrap();
        let text = std::fs::read_to_string(&out).unwrap();
        let aaron = text.split("\n0 ").find(|rec| rec.contains("NAME Aaron /Mukasa/")).unwrap();
        assert!(!aaron.contains("BIRT") && !aaron.contains("2001"), "name only: {aaron}");
        assert!(r.private > 10);
    }

    #[test]
    fn gdz_round_trip_with_media() {
        let tree = tempfile::tempdir().unwrap();
        let mut c = crate::db::open_memory();
        let p = crate::family::tests::person(&mut c, "Ann", "1900");
        let img = tree.path().join("ann.png");
        image::RgbImage::from_pixel(40, 30, image::Rgb([200, 10, 10])).save(&img).unwrap();
        let mut tx = Tx::begin(&mut c, "m").unwrap();
        media::import(&mut tx, tree.path(), &[img.to_string_lossy().into()], Some(p)).unwrap();
        tx.commit().unwrap();
        for (version, file) in [(Version::V7, "a.gdz"), (Version::V551, "a.ged")] {
            let outdir = tempfile::tempdir().unwrap();
            let out = outdir.path().join(file);
            assert_eq!(export(&c, tree.path(), &out, version, Privacy::None).unwrap().media, 1);
            let dir2 = tempfile::tempdir().unwrap();
            let mut c2 = crate::db::open_memory();
            let r = import_file(&mut c2, dir2.path(), &out).unwrap();
            assert_eq!(r.media, 1, "{version:?} {:?}", r.media_missing);
            assert!(r.media_missing.is_empty());
            let portrait: Option<i64> = c2.query_row("SELECT portrait_media FROM person", [], |r| r.get(0)).unwrap();
            assert!(portrait.is_some());
            assert!(!dir2.path().join("import-tmp").exists(), "temporary files removed");
        }
    }

    #[test]
    fn refuses_files_that_are_not_gedcom() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("x.ged");
        std::fs::write(&f, "hello world").unwrap();
        let mut c = crate::db::open_memory();
        assert!(import_file(&mut c, dir.path(), &f).is_err());
    }
}
