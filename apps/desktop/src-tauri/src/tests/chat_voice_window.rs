use super::*;

const SIZE: PhysicalSize<u32> = PhysicalSize::new(368, 200);
const AREA: Area = (PhysicalPosition::new(100, 50), PhysicalSize::new(1000, 700));

#[test]
fn a_window_inside_the_area_stays_where_it_is() {
    let at = PhysicalPosition::new(300, 200);

    assert_eq!(clamp(at, SIZE, AREA), at);
}

#[test]
fn a_window_past_any_side_is_pulled_back_in() {
    assert_eq!(
        clamp(PhysicalPosition::new(0, 200), SIZE, AREA),
        PhysicalPosition::new(100, 200)
    );
    assert_eq!(
        clamp(PhysicalPosition::new(900, 200), SIZE, AREA),
        PhysicalPosition::new(732, 200)
    );
    assert_eq!(
        clamp(PhysicalPosition::new(300, 0), SIZE, AREA),
        PhysicalPosition::new(300, 50)
    );
    assert_eq!(
        clamp(PhysicalPosition::new(300, 700), SIZE, AREA),
        PhysicalPosition::new(300, 550)
    );
}

#[test]
fn a_window_larger_than_the_area_is_pinned_top_left() {
    let big = PhysicalSize::new(2000, 1000);

    assert_eq!(
        clamp(PhysicalPosition::new(500, 500), big, AREA),
        PhysicalPosition::new(100, 50)
    );
}

#[test]
fn a_point_belongs_to_the_screen_that_holds_it() {
    let origin = PhysicalPosition::new(-1920, 0);
    let extent = PhysicalSize::new(1920, 1080);

    assert!(holds(&origin, &extent, PhysicalPosition::new(-10, 500)));
    assert!(!holds(&origin, &extent, PhysicalPosition::new(0, 500)));
}
