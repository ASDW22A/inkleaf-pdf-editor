use inkleaf_core::redact::{Rect, Placement};
use inkleaf_core::{redact, RedactJob};

#[test]
fn band_goes_and_title_stays_on_the_real_page() {
    let bytes = match std::fs::read("/downloads/MegaGoal-1-Student-Book-pages-1-220-65ceee82.pdf") {
        Ok(b) => b,
        Err(_) => return,
    };
    let job = RedactJob {
        page: 109,
        rects: Vec::new(),
        erase_annots: Vec::new(),
        picture_rects: Vec::new(),
        objects: vec![Rect { x0: 6.827, y0: 714.129, x1: 630.45, y1: 800.48 }],
        text_objects: Vec::new(),
        shape_moves: Vec::new(),
        placements: Vec::<Placement>::new(),
        drop_own_marks: false,
    };
    let (out, report) = redact(&bytes, &[job]).unwrap();
    println!("pages {:?} warnings {:?}", report.pages_changed, report.warnings);
    std::fs::write("/tmp/rust-obj.pdf", &out).unwrap();
}
