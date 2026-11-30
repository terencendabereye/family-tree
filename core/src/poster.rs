//! Poster export: the SVG the window draws (built by the UI, photos embedded as data URIs)
//! written as SVG, rendered to PNG, or converted to PDF — one large page, or tiled over A4/A3
//! sheets with overlap and page labels so it can be printed at home and taped together.
//! Fonts used by the drawing (Segoe UI) are embedded in the PDF.

use crate::error::{fail, R};
use pdf_writer::{Content, Finish, Name, Pdf, Rect, Ref, Str};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, OnceLock};
use svg2pdf::usvg;

#[derive(Deserialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    Svg,
    Png,
    Pdf,
}

#[derive(Deserialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Paper {
    /// one page the size of the drawing
    Single,
    A4,
    A3,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PosterOptions {
    pub format: Format,
    pub paper: Paper,
    #[serde(default)]
    pub landscape: bool,
    /// PNG resolution as a multiple of screen size (1 = 96 dpi)
    #[serde(default = "one")]
    pub scale: f32,
    /// PDF: points per SVG pixel on tiled pages (0.75 = actual screen size)
    #[serde(default = "print_scale")]
    pub print_scale: f32,
}

fn one() -> f32 {
    1.0
}
fn print_scale() -> f32 {
    0.75
}

#[derive(Serialize, Debug)]
pub struct PosterReport {
    pub path: String,
    pub pages: usize,
    pub width: u32,
    pub height: u32,
}

fn fonts() -> Arc<usvg::fontdb::Database> {
    static DB: OnceLock<Arc<usvg::fontdb::Database>> = OnceLock::new();
    DB.get_or_init(|| {
        let mut db = usvg::fontdb::Database::new();
        db.load_system_fonts();
        // Segoe UI on Windows; on a Linux server the first of these that is installed
        let have = |name: &str| db.faces().any(|f| f.families.iter().any(|(n, _)| n == name));
        if let Some(family) = ["Segoe UI", "Noto Sans", "DejaVu Sans", "Liberation Sans", "Arial"].into_iter().find(|n| have(n)) {
            db.set_sans_serif_family(family);
        }
        Arc::new(db)
    })
    .clone()
}

pub fn parse(svg: &str) -> R<usvg::Tree> {
    let opts = usvg::Options { fontdb: fonts(), ..Default::default() };
    Ok(usvg::Tree::from_str(svg, &opts)?)
}

/// Largest PNG we make (pixels); bigger requests are scaled down.
const MAX_PIXELS: f32 = 160_000_000.0;
/// PDF viewers refuse pages larger than 200 inches.
const MAX_PAGE_PT: f32 = 14_000.0;

pub fn export(svg: &str, out: &Path, o: &PosterOptions) -> R<PosterReport> {
    let tmp = out.with_extension("part");
    let report = match o.format {
        Format::Svg => {
            std::fs::write(&tmp, svg)?;
            let t = parse(svg)?;
            PosterReport { path: String::new(), pages: 1, width: t.size().width() as u32, height: t.size().height() as u32 }
        }
        Format::Png => {
            let t = parse(svg)?;
            let (w, h) = (t.size().width(), t.size().height());
            let mut s = o.scale.clamp(0.25, 8.0);
            // a small server can lower the limit (each pixel needs 4 bytes while rendering)
            let max = std::env::var("FT_MAX_PNG_MEGAPIXELS").ok().and_then(|v| v.parse::<f32>().ok()).map(|m| m * 1e6).unwrap_or(MAX_PIXELS);
            if w * h * s * s > max {
                s = (max / (w * h)).sqrt();
            }
            let (pw, ph) = ((w * s).ceil() as u32, (h * s).ceil() as u32);
            let Some(mut pixmap) = resvg::tiny_skia::Pixmap::new(pw.max(1), ph.max(1)) else {
                return fail("The image would be too large.");
            };
            resvg::render(&t, resvg::tiny_skia::Transform::from_scale(s, s), &mut pixmap.as_mut());
            std::fs::write(&tmp, pixmap.encode_png()?)?;
            PosterReport { path: String::new(), pages: 1, width: pw, height: ph }
        }
        Format::Pdf => {
            let t = parse(svg)?;
            let (bytes, pages) = pdf(&t, o)?;
            std::fs::write(&tmp, bytes)?;
            PosterReport { path: String::new(), pages, width: t.size().width() as u32, height: t.size().height() as u32 }
        }
    };
    std::fs::rename(&tmp, out)?;
    Ok(PosterReport { path: out.to_string_lossy().into(), ..report })
}

fn pdf(tree: &usvg::Tree, o: &PosterOptions) -> R<(Vec<u8>, usize)> {
    let (w, h) = (tree.size().width(), tree.size().height());
    let opts = svg2pdf::ConversionOptions { embed_text: true, ..Default::default() };
    let (chunk, svg_ref) = svg2pdf::to_chunk(tree, opts).map_err(|e| crate::error::AppError(format!("PDF conversion failed: {e}")))?;

    let mut alloc = Ref::new(1);
    let catalog = alloc.bump();
    let tree_ref = alloc.bump();
    let font = alloc.bump();
    let mut map = HashMap::new();
    let chunk = chunk.renumber(|old| *map.entry(old).or_insert_with(|| alloc.bump()));
    let svg_ref = map[&svg_ref];
    let svg_name = Name(b"S1");
    let font_name = Name(b"F1");

    // page layout
    struct Page {
        w: f32,
        h: f32,
        /// SVG point at the top-left of the printable area
        x0: f32,
        y0: f32,
        k: f32,
        margin: f32,
        label: Option<String>,
    }
    let mut pages: Vec<Page> = vec![];
    match o.paper {
        Paper::Single => {
            let margin = 24.0;
            let k = (0.75f32).min((MAX_PAGE_PT - 2.0 * margin) / w.max(h));
            pages.push(Page { w: w * k + 2.0 * margin, h: h * k + 2.0 * margin, x0: 0.0, y0: 0.0, k, margin, label: None });
        }
        Paper::A4 | Paper::A3 => {
            let (mut pw, mut ph) = if o.paper == Paper::A4 { (595.0, 842.0) } else { (842.0, 1191.0) };
            if o.landscape {
                std::mem::swap(&mut pw, &mut ph);
            }
            let margin = 28.0;
            let overlap = 18.0;
            let k = o.print_scale.clamp(0.1, 3.0);
            let (aw, ah) = (pw - 2.0 * margin, ph - 2.0 * margin);
            // step between pages, in SVG pixels
            let (sx, sy) = ((aw - overlap) / k, (ah - overlap) / k);
            let cols = ((w - aw / k) / sx).ceil().max(0.0) as usize + 1;
            let rows = ((h - ah / k) / sy).ceil().max(0.0) as usize + 1;
            if rows * cols > 400 {
                return fail(format!("That would print on {} pages. Choose a smaller scale or the single large page.", rows * cols));
            }
            for r in 0..rows {
                for c in 0..cols {
                    pages.push(Page {
                        w: pw,
                        h: ph,
                        x0: c as f32 * sx,
                        y0: r as f32 * sy,
                        k,
                        margin,
                        label: Some(format!("Row {} column {}   ({} of {})", r + 1, c + 1, r * cols + c + 1, rows * cols)),
                    });
                }
            }
        }
    }

    let mut pdf = Pdf::new();
    let page_refs: Vec<(Ref, Ref)> = pages.iter().map(|_| (alloc.bump(), alloc.bump())).collect();
    pdf.catalog(catalog).pages(tree_ref);
    pdf.pages(tree_ref).kids(page_refs.iter().map(|(p, _)| *p)).count(pages.len() as i32);
    pdf.type1_font(font).base_font(Name(b"Helvetica"));
    for (pg, (page_id, content_id)) in pages.iter().zip(&page_refs) {
        let mut page = pdf.page(*page_id);
        page.media_box(Rect::new(0.0, 0.0, pg.w, pg.h));
        page.parent(tree_ref);
        page.contents(*content_id);
        let mut res = page.resources();
        res.x_objects().pair(svg_name, svg_ref);
        res.fonts().pair(font_name, font);
        res.finish();
        page.finish();

        let mut c = Content::new();
        let m = pg.margin;
        c.save_state();
        c.rect(m, m, pg.w - 2.0 * m, pg.h - 2.0 * m);
        c.clip_nonzero();
        c.end_path();
        // the chunk's XObject is a 1x1 pt square holding the whole drawing
        let e = m - pg.k * pg.x0;
        let f = pg.h - m - pg.k * (h - pg.y0);
        c.transform([w * pg.k, 0.0, 0.0, h * pg.k, e, f]);
        c.x_object(svg_name);
        c.restore_state();
        if let Some(label) = &pg.label {
            // corner marks and a label, to line the sheets up
            c.set_stroke_gray(0.55);
            c.set_line_width(0.5);
            for (x, y) in [(m, m), (pg.w - m, m), (m, pg.h - m), (pg.w - m, pg.h - m)] {
                c.move_to(x - 10.0, y);
                c.line_to(x + 10.0, y);
                c.move_to(x, y - 10.0);
                c.line_to(x, y + 10.0);
            }
            c.stroke();
            c.set_fill_gray(0.45);
            c.begin_text();
            c.set_font(font_name, 7.0);
            c.next_line(m, 12.0);
            c.show(Str(label.as_bytes()));
            c.end_text();
        }
        pdf.stream(*content_id, &c.finish());
    }
    pdf.extend(&chunk);
    Ok((pdf.finish(), pages.len()))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SVG: &str = r##"<svg xmlns="http://www.w3.org/2000/svg" width="3000" height="1200" viewBox="0 0 3000 1200">
      <style>.card { fill: #fff; stroke: #888 } text { font-family: 'Segoe UI', sans-serif; font-size: 14px }</style>
      <rect width="3000" height="1200" fill="#f7f5f1"/>
      <rect class="card" x="20" y="20" width="200" height="80" rx="14"/>
      <text x="40" y="60">Joseph Mukasa</text>
      <image x="300" y="20" width="10" height="10" href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="/>
    </svg>"##;

    fn opts(format: Format, paper: Paper) -> PosterOptions {
        PosterOptions { format, paper, landscape: true, scale: 2.0, print_scale: 0.75 }
    }

    #[test]
    fn exports_svg_png_and_pdfs() {
        let d = tempfile::tempdir().unwrap();
        let r = export(SVG, &d.path().join("t.svg"), &opts(Format::Svg, Paper::Single)).unwrap();
        assert_eq!((r.width, r.height), (3000, 1200));
        let png = d.path().join("t.png");
        let r = export(SVG, &png, &opts(Format::Png, Paper::Single)).unwrap();
        assert_eq!((r.width, r.height), (6000, 2400));
        let img = image::open(&png).unwrap();
        assert_eq!(img.width(), 6000);
        let p = d.path().join("one.pdf");
        let r = export(SVG, &p, &opts(Format::Pdf, Paper::Single)).unwrap();
        assert_eq!(r.pages, 1);
        let bytes = std::fs::read(&p).unwrap();
        assert!(bytes.starts_with(b"%PDF-"));
        assert!(bytes.windows(8).any(|w| w == b"FontFile"), "font embedded");
        let p = d.path().join("tiles.pdf");
        let r = export(SVG, &p, &opts(Format::Pdf, Paper::A4)).unwrap();
        // 3000x1200 px at 0.75 pt/px = 2250x900 pt; A4 landscape printable 786x539 minus overlap
        assert_eq!(r.pages, 3 * 2);
        let text = String::from_utf8_lossy(&std::fs::read(&p).unwrap()).to_string();
        assert_eq!(text.matches("/Type /Page\n").count() + text.matches("/Type /Page ").count() + text.matches("/Type /Page>").count(), 6, "6 pages in the file");
        assert!(!d.path().join("tiles.part").exists());
    }
}
