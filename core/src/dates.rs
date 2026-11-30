//! Flexible genealogical dates: "12 Mar 1950", "Mar 1950", "1950", "c. 1950", "before 1950",
//! "between 1900 and 1910", "1900-1910", "12/03/1950" (day first), ISO "1950-03-12", and the
//! GEDCOM forms ("ABT 1950", "BET 1900 AND 1910", "FROM 1900 TO 1910", "EST 1950").
//! Anything that cannot be understood is kept as text, never rejected.

use serde::Serialize;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Qual {
    #[default]
    Exact,
    About,
    Estimated,
    Before,
    After,
    Between,
    Range,
    Text,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct Ymd {
    pub y: Option<i32>,
    pub m: Option<u8>,
    pub d: Option<u8>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct FlexDate {
    pub qual: Qual,
    pub a: Ymd,
    pub b: Option<Ymd>,
    pub text: String,
}

const MONTHS: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH_NAMES: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

fn days_in_month(y: Option<i32>, m: u8) -> u8 {
    match m {
        4 | 6 | 9 | 11 => 30,
        2 => match y {
            Some(y) if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 => 29,
            Some(_) => 28,
            None => 29,
        },
        _ => 31,
    }
}

fn month_of(tok: &str) -> Option<u8> {
    let t = tok.trim_end_matches('.');
    if t.len() < 3 {
        return None;
    }
    // "sept" and full names; also French GEDCOM-ish abbreviations are out of scope
    MONTHS.iter().position(|m| t.starts_with(m)).map(|i| i as u8 + 1)
        .filter(|_| t.chars().all(|c| c.is_alphabetic()))
}

/// One calendar date (no qualifier).
fn parse_single(s: &str) -> Option<Ymd> {
    let s = s.trim().trim_end_matches(['.', ',']);
    if s.is_empty() {
        return None;
    }
    // ISO 1950-03-12 / 1950-03
    let dash: Vec<&str> = s.split('-').collect();
    if dash.len() >= 2 && dash[0].len() == 4 && dash.iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit())) {
        let y = dash[0].parse().ok()?;
        let m: u8 = dash[1].parse().ok()?;
        let d: Option<u8> = if dash.len() > 2 { Some(dash[2].parse().ok()?) } else { None };
        return valid(Ymd { y: Some(y), m: Some(m), d });
    }
    let toks: Vec<&str> = s
        .split(|c: char| c.is_whitespace() || c == '/' || c == '.' || c == ',' || c == '-')
        .filter(|t| !t.is_empty())
        .collect();
    if toks.is_empty() || toks.len() > 3 {
        return None;
    }
    let mut month: Option<u8> = None;
    let mut nums: Vec<(u32, usize)> = vec![]; // value, digit count
    for t in &toks {
        if let Some(m) = month_of(t) {
            if month.is_some() {
                return None;
            }
            month = Some(m);
            continue;
        }
        // "1st", "2nd", "23rd", "4th"
        let digits = ["st", "nd", "rd", "th"].iter().find_map(|s| t.strip_suffix(s)).unwrap_or(t);
        if !digits.is_empty() && digits.chars().all(|c| c.is_ascii_digit()) {
            nums.push((digits.parse().ok()?, digits.len()));
        } else {
            return None;
        }
    }
    let is_year = |n: u32, len: usize| len >= 3 || n > 31;
    let ymd = match (month, nums.as_slice()) {
        (None, [(y, l)]) if is_year(*y, *l) => Ymd { y: Some(*y as i32), m: None, d: None },
        (Some(m), []) => Ymd { y: None, m: Some(m), d: None },
        (Some(m), [(y, l)]) if is_year(*y, *l) => Ymd { y: Some(*y as i32), m: Some(m), d: None },
        (Some(m), [(d, _)]) => Ymd { y: None, m: Some(m), d: Some(*d as u8) },
        (Some(m), [(a, la), (b, lb)]) => {
            if is_year(*b, *lb) {
                Ymd { y: Some(*b as i32), m: Some(m), d: Some(*a as u8) }
            } else if is_year(*a, *la) {
                Ymd { y: Some(*a as i32), m: Some(m), d: Some(*b as u8) }
            } else {
                return None;
            }
        }
        (None, [(a, _), (b, _), (y, ly)]) if is_year(*y, *ly) => {
            // day first unless that is impossible
            let (d, m) = if *b > 12 && *a <= 12 { (*b, *a) } else { (*a, *b) };
            Ymd { y: Some(*y as i32), m: Some(m as u8), d: Some(d as u8) }
        }
        (None, [(a, _), (y, ly)]) if is_year(*y, *ly) && *a <= 12 => Ymd { y: Some(*y as i32), m: Some(*a as u8), d: None },
        _ => return None,
    };
    valid(ymd)
}

fn valid(v: Ymd) -> Option<Ymd> {
    if let Some(m) = v.m {
        if !(1..=12).contains(&m) {
            return None;
        }
        if let Some(d) = v.d {
            if d == 0 || d > days_in_month(v.y, m) {
                return None;
            }
        }
    } else if v.d.is_some() {
        return None;
    }
    if let Some(y) = v.y {
        if !(1..=9999).contains(&y) {
            return None;
        }
    }
    if v.y.is_none() && v.m.is_none() {
        return None;
    }
    Some(v)
}

fn strip_prefix_any<'a>(s: &'a str, prefixes: &[&str]) -> Option<&'a str> {
    for p in prefixes {
        if let Some(rest) = s.strip_prefix(p) {
            let rest_trim = rest.trim_start();
            // a word prefix must be followed by a space or digit (so "abt" doesn't eat "abtxyz")
            let ok = p.ends_with('.') || p.ends_with('~') || p.ends_with('<') || p.ends_with('>')
                || rest.starts_with(' ') || rest.starts_with(|c: char| c.is_ascii_digit());
            if ok && !rest_trim.is_empty() {
                return Some(rest_trim);
            }
        }
    }
    None
}

/// Parse user or GEDCOM text. `None` for empty input.
pub fn parse(input: &str) -> Option<FlexDate> {
    let text = input.trim().to_string();
    if text.is_empty() {
        return None;
    }
    let s = text.to_lowercase().replace('–', "-").replace('—', "-");
    let s = s.trim().trim_start_matches('(').trim_end_matches(')').trim().to_string();
    let mk = |qual, a, b| Some(FlexDate { qual, a, b, text: text.clone() });

    // between X and Y / bet X and Y / from X to Y
    for (pre, sep, qual) in [
        (&["between ", "bet ", "bet. "][..], " and ", Qual::Between),
        (&["from "][..], " to ", Qual::Range),
    ] {
        if let Some(rest) = strip_prefix_any(&s, pre) {
            if let Some((x, y)) = rest.split_once(sep) {
                if let (Some(a), Some(b)) = (parse_single(x), parse_single(y)) {
                    return mk(qual, a, Some(b));
                }
            }
        }
    }
    // 1900-1910 / 1900 - 1910 / 1900 to 1910
    if let Some((x, y)) = s.split_once(" to ").or_else(|| {
        let parts: Vec<&str> = s.split('-').map(str::trim).collect();
        (parts.len() == 2 && parts.iter().all(|p| p.len() >= 3 && p.chars().all(|c| c.is_ascii_digit())))
            .then(|| s.split_once('-').unwrap())
    }) {
        if let (Some(a), Some(b)) = (parse_single(x), parse_single(y)) {
            return mk(Qual::Between, a, Some(b));
        }
    }
    let quals: [(&[&str], Qual); 4] = [
        (&["about", "abt.", "abt", "approximately", "approx.", "approx", "around", "circa", "ca.", "ca", "c.", "c", "~"], Qual::About),
        (&["estimated", "est.", "est", "calculated", "cal.", "cal", "int"], Qual::Estimated),
        (&["before", "bef.", "bef", "<"], Qual::Before),
        (&["after", "aft.", "aft", ">"], Qual::After),
    ];
    for (pre, qual) in quals {
        if let Some(rest) = strip_prefix_any(&s, pre) {
            if let Some(a) = parse_single(rest) {
                return mk(qual, a, None);
            }
        }
    }
    if let Some(a) = parse_single(&s) {
        return mk(Qual::Exact, a, None);
    }
    mk(Qual::Text, Ymd::default(), None)
}

fn fmt_ymd(v: &Ymd, gedcom: bool) -> String {
    let mut out = vec![];
    if let Some(d) = v.d {
        out.push(d.to_string());
    }
    if let Some(m) = v.m {
        let name = MONTH_NAMES[m as usize - 1];
        out.push(if gedcom { name.to_uppercase() } else { name.to_string() });
    }
    if let Some(y) = v.y {
        out.push(y.to_string());
    }
    out.join(" ")
}

impl FlexDate {
    /// Normalised text, stored in the database. Parsing it again gives the same date.
    pub fn display(&self) -> String {
        let a = fmt_ymd(&self.a, false);
        match self.qual {
            Qual::Exact => a,
            Qual::About => format!("c. {a}"),
            Qual::Estimated => format!("est. {a}"),
            Qual::Before => format!("before {a}"),
            Qual::After => format!("after {a}"),
            Qual::Between => format!("between {a} and {}", fmt_ymd(self.b.as_ref().unwrap(), false)),
            Qual::Range => format!("from {a} to {}", fmt_ymd(self.b.as_ref().unwrap(), false)),
            Qual::Text => self.text.clone(),
        }
    }

    pub fn gedcom(&self) -> String {
        let a = fmt_ymd(&self.a, true);
        match self.qual {
            Qual::Exact => a,
            Qual::About => format!("ABT {a}"),
            Qual::Estimated => format!("EST {a}"),
            Qual::Before => format!("BEF {a}"),
            Qual::After => format!("AFT {a}"),
            Qual::Between => format!("BET {a} AND {}", fmt_ymd(self.b.as_ref().unwrap(), true)),
            Qual::Range => format!("FROM {a} TO {}", fmt_ymd(self.b.as_ref().unwrap(), true)),
            Qual::Text => format!("({})", self.text.replace(['(', ')'], "")),
        }
    }

    /// Sortable integer yyyymmdd (missing parts are 0). "before X" sorts just before X.
    pub fn sort_key(&self) -> Option<i64> {
        if self.qual == Qual::Text {
            return None;
        }
        let y = self.a.y? as i64;
        let k = y * 10000 + self.a.m.unwrap_or(0) as i64 * 100 + self.a.d.unwrap_or(0) as i64;
        Some(if self.qual == Qual::Before { k - 1 } else { k })
    }

    pub fn year(&self) -> Option<i32> {
        self.a.y
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn disp(s: &str) -> String {
        parse(s).unwrap().display()
    }

    #[test]
    fn simple_forms() {
        assert_eq!(disp("1950"), "1950");
        assert_eq!(disp("12 March 1950"), "12 Mar 1950");
        assert_eq!(disp("March 12, 1950"), "12 Mar 1950");
        assert_eq!(disp("mar 1950"), "Mar 1950");
        assert_eq!(disp("12/03/1950"), "12 Mar 1950");
        assert_eq!(disp("03/25/1950"), "25 Mar 1950"); // impossible as day-first
        assert_eq!(disp("1950-03-12"), "12 Mar 1950");
        assert_eq!(disp("1st Jan 1900"), "1 Jan 1900");
        assert_eq!(disp("29 Feb 2000"), "29 Feb 2000");
    }

    #[test]
    fn qualifiers() {
        assert_eq!(disp("about 1950"), "c. 1950");
        assert_eq!(disp("c.1950"), "c. 1950");
        assert_eq!(disp("ABT 1950"), "c. 1950");
        assert_eq!(disp("~1950"), "c. 1950");
        assert_eq!(disp("bef 3 JAN 1920"), "before 3 Jan 1920");
        assert_eq!(disp("after 1920"), "after 1920");
        assert_eq!(disp("EST 1900"), "est. 1900");
        assert_eq!(disp("BET 1900 AND 1910"), "between 1900 and 1910");
        assert_eq!(disp("1900-1910"), "between 1900 and 1910");
        assert_eq!(disp("1900 – 1910"), "between 1900 and 1910");
        assert_eq!(disp("FROM 1900 TO 1910"), "from 1900 to 1910");
    }

    #[test]
    fn invalid_kept_as_text() {
        let d = parse("when the war ended").unwrap();
        assert_eq!(d.qual, Qual::Text);
        assert_eq!(d.display(), "when the war ended");
        assert_eq!(d.sort_key(), None);
        assert_eq!(parse("31 Feb 1950").unwrap().qual, Qual::Text);
        assert_eq!(parse("29 Feb 1900").unwrap().qual, Qual::Text);
        assert!(parse("   ").is_none());
    }

    #[test]
    fn round_trip_and_gedcom() {
        for s in ["1950", "12 Mar 1950", "c. 1950", "before 1920", "between 1900 and 1910", "from 1 Jan 1900 to 1910", "est. 1800", "Mar 1950"] {
            let d = parse(s).unwrap();
            assert_eq!(d.display(), s);
            assert_eq!(parse(&d.gedcom()).unwrap().display(), s, "gedcom round trip of {s}");
        }
        assert_eq!(parse("about 12 mar 1950").unwrap().gedcom(), "ABT 12 MAR 1950");
    }

    #[test]
    fn sort_keys() {
        assert_eq!(parse("12 Mar 1950").unwrap().sort_key(), Some(19500312));
        assert_eq!(parse("1950").unwrap().sort_key(), Some(19500000));
        assert!(parse("before 1950").unwrap().sort_key() < parse("1950").unwrap().sort_key());
    }
}
