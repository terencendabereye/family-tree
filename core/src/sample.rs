//! "Try the sample family": a five-generation family showing what the app handles — several
//! partnerships over time with children from each, adoption, step, foster and guardian links,
//! a child recorded with one parent, and two families joined by a partnership.

use crate::error::R;
use crate::family::{add_parent_link, add_partnership, add_person};
use crate::journal::{Row, Tx};
use rusqlite::Connection;
use serde_json::{json, Value as J};

fn obj(v: J) -> Row {
    v.as_object().unwrap().clone()
}

pub fn build(conn: &mut Connection) -> R<()> {
    let mut tx = Tx::begin_unjournaled(conn)?;
    let p = |tx: &mut Tx, given: &str, surname: &str, sex: &str, birth: &str, death: &str, extra: J| -> R<i64> {
        let mut row = obj(json!({"given": given, "surname": surname, "sex": sex, "birth_date": birth, "death_date": death}));
        if let J::Object(m) = extra {
            row.extend(m);
        }
        add_person(tx, row)
    };
    let none = J::Null;

    // generation 0
    let edward = p(&mut tx, "Edward", "Kizza", "male", "1895", "1960", json!({"birth_place": "Masaka", "occupation": "Teacher"}))?;
    let mary = p(&mut tx, "Mary", "Nalubega", "female", "about 1900", "1971", json!({"birth_place": "Masaka"}))?;
    let yosefu = p(&mut tx, "Yosefu", "Mukasa", "male", "1890", "1950", json!({"occupation": "Farmer"}))?;

    // generation 1
    let joseph = p(&mut tx, "Joseph", "Mukasa", "male", "14 Feb 1921", "3 Aug 1994", json!({
        "birth_place": "Mityana", "death_place": "Kampala", "occupation": "Railway engineer",
        "summary": "Built the family home in Ntinda.",
        "biography": "Joseph trained as an engineer with the railway and worked on the line to **Kasese**.\n\nHe was known for his patience and for the mango trees he planted at every house he lived in."
    }))?;
    let ruth = p(&mut tx, "Ruth", "Nakato", "female", "2 Jun 1925", "11 Nov 2010", json!({"birth_surname": "Kizza", "birth_place": "Masaka", "occupation": "Nurse"}))?;
    let george = p(&mut tx, "George", "Kizza", "male", "1928", "2001", none.clone())?;
    let alice = p(&mut tx, "Alice", "Kizza", "female", "1932", "2015", none.clone())?;

    // generation 2
    let daniel = p(&mut tx, "Daniel", "Mukasa", "male", "5 Jan 1948", "", json!({"occupation": "Surveyor", "birth_place": "Kampala"}))?;
    let grace = p(&mut tx, "Grace", "Lwanga", "female", "1951", "", json!({"birth_surname": "Mukasa", "occupation": "Headteacher"}))?;
    let samuel = p(&mut tx, "Samuel", "Mukasa", "male", "1955", "2018", none.clone())?;
    let esther = p(&mut tx, "Esther", "Nambi", "female", "1950", "", none.clone())?;
    let florence = p(&mut tx, "Florence", "Achieng", "female", "1956", "", json!({"birth_place": "Kisumu"}))?;
    let thomas = p(&mut tx, "Thomas", "Lwanga", "male", "1950", "2020", none.clone())?;
    let agnes = p(&mut tx, "Agnes", "Namubiru", "female", "1958", "", none.clone())?;
    let stephen = p(&mut tx, "Stephen", "Kizza", "male", "1960", "", none.clone())?;

    // generation 3
    let peter = p(&mut tx, "Peter", "Mukasa", "male", "1973", "", json!({"occupation": "Doctor"}))?;
    let miriam = p(&mut tx, "Miriam", "Kato", "female", "1976", "", json!({"birth_surname": "Mukasa"}))?;
    let kevin = p(&mut tx, "Kevin", "Otieno", "male", "1979", "", none.clone())?;
    let brian = p(&mut tx, "Brian", "Mukasa", "male", "1985", "", none.clone())?;
    let joy = p(&mut tx, "Joy", "Mukasa", "female", "1988", "", none.clone())?;
    let sarah = p(&mut tx, "Sarah", "Mukasa", "female", "1995", "", none.clone())?;
    let ivan = p(&mut tx, "Ivan", "Lwanga", "male", "1978", "", none.clone())?;
    let diana = p(&mut tx, "Diana", "Wasswa", "female", "1981", "", json!({"birth_surname": "Lwanga"}))?;
    let moses = p(&mut tx, "Moses", "Mukasa", "male", "1982", "", none.clone())?;
    let rachel = p(&mut tx, "Rachel", "Mukasa", "female", "1986", "", none.clone())?;
    let linda = p(&mut tx, "Linda", "Mukasa", "female", "1975", "", json!({"birth_surname": "Okello"}))?;
    let james = p(&mut tx, "James", "Ssali", "male", "1974", "", none.clone())?;
    let henry = p(&mut tx, "Henry", "Kato", "male", "1970", "", none.clone())?;
    let patricia = p(&mut tx, "Patricia", "Mukasa", "female", "1987", "", none.clone())?;
    let paul = p(&mut tx, "Paul", "Wasswa", "male", "1979", "", none.clone())?;

    // generation 4
    let aaron = p(&mut tx, "Aaron", "Mukasa", "male", "2001", "", none.clone())?;
    let faith = p(&mut tx, "Faith", "Mukasa", "female", "2004", "", none.clone())?;
    let nathan = p(&mut tx, "Nathan", "Ssali", "male", "2000", "", none.clone())?;
    let leah = p(&mut tx, "Leah", "Kato", "female", "2008", "", none.clone())?;
    let ethan = p(&mut tx, "Ethan", "Mukasa", "male", "2015", "", none.clone())?;
    let isaac = p(&mut tx, "Isaac", "Mukasa", "male", "2010", "", none.clone())?;
    let mark = p(&mut tx, "Mark", "Wasswa", "male", "2009", "", none.clone())?;
    let ali = p(&mut tx, "Ali", "Hassan", "male", "2012", "", none.clone())?;

    let couple = |tx: &mut Tx, a: i64, b: i64, extra: J| -> R<i64> { add_partnership(tx, Some(a), Some(b), obj(extra)) };
    let kids = |tx: &mut Tx, pa: i64, a: i64, b: i64, children: &[i64], kind: &str| -> R<()> {
        for c in children {
            add_parent_link(tx, a, *c, kind, Some(pa))?;
            add_parent_link(tx, b, *c, kind, Some(pa))?;
        }
        Ok(())
    };

    let p0 = couple(&mut tx, edward, mary, json!({"start_date": "1920", "end_date": "1960", "end_reason": "widowed"}))?;
    kids(&mut tx, p0, edward, mary, &[ruth, george], "biological")?;
    add_parent_link(&mut tx, yosefu, joseph, "biological", None)?;

    let p1 = couple(&mut tx, joseph, ruth, json!({"start_date": "12 Dec 1946", "start_place": "Rubaga Cathedral"}))?;
    kids(&mut tx, p1, joseph, ruth, &[daniel, grace, samuel], "biological")?;
    let pg = couple(&mut tx, george, alice, json!({"start_date": "1957"}))?;
    kids(&mut tx, pg, george, alice, &[stephen], "biological")?;

    let d1 = couple(&mut tx, daniel, esther, json!({"start_date": "1972", "end_date": "1980", "end_reason": "divorced"}))?;
    kids(&mut tx, d1, daniel, esther, &[peter, miriam], "biological")?;
    let d2 = couple(&mut tx, daniel, florence, json!({"start_date": "1983"}))?;
    kids(&mut tx, d2, daniel, florence, &[brian, joy], "biological")?;
    kids(&mut tx, d2, daniel, florence, &[sarah], "adoptive")?;
    // Kevin is Florence's son from before; Daniel is his step-father
    add_parent_link(&mut tx, florence, kevin, "biological", None)?;
    add_parent_link(&mut tx, daniel, kevin, "step", Some(d2))?;

    let g1 = couple(&mut tx, grace, thomas, json!({"start_date": "1976", "end_date": "2020", "end_reason": "widowed"}))?;
    kids(&mut tx, g1, grace, thomas, &[ivan, diana], "biological")?;
    let s1 = couple(&mut tx, samuel, agnes, json!({"start_date": "1980", "end_date": "2018", "end_reason": "widowed"}))?;
    kids(&mut tx, s1, samuel, agnes, &[moses, rachel], "biological")?;

    let pe = couple(&mut tx, peter, linda, json!({"start_date": "2000"}))?;
    kids(&mut tx, pe, peter, linda, &[aaron, faith], "biological")?;
    let m1 = couple(&mut tx, miriam, james, json!({"kind": "partners", "start_date": "1998", "end_date": "2003", "end_reason": "separated"}))?;
    kids(&mut tx, m1, miriam, james, &[nathan], "biological")?;
    let m2 = couple(&mut tx, miriam, henry, json!({"start_date": "2006"}))?;
    kids(&mut tx, m2, miriam, henry, &[leah], "biological")?;
    let br = couple(&mut tx, brian, patricia, json!({"start_date": "2013"}))?;
    kids(&mut tx, br, brian, patricia, &[ethan], "biological")?;
    add_parent_link(&mut tx, moses, isaac, "biological", None)?;
    add_parent_link(&mut tx, grace, isaac, "guardian", None)?;
    let di = couple(&mut tx, diana, paul, json!({"start_date": "2007"}))?;
    kids(&mut tx, di, diana, paul, &[mark], "biological")?;
    kids(&mut tx, di, diana, paul, &[ali], "foster")?;
    let _ = (ivan, joy, rachel, kevin, stephen);
    tx.commit()?;
    crate::db::meta_set(conn, "name", "Sample family")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn sample_builds_cleanly() {
        let mut c = crate::db::open_memory();
        super::build(&mut c).unwrap();
        let t = crate::family::tree_data(&c).unwrap();
        assert_eq!(t.people.len(), 38);
        assert!(crate::journal::history(&c, None).unwrap().undo.is_none(), "sample must not fill undo history");
        assert!(crate::family::check_data(&c).unwrap().is_empty(), "{:?}", crate::family::check_data(&c).unwrap());
    }
}
