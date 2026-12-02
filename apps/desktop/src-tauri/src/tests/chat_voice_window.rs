use super::*;

const SIZE: LogicalSize<f64> = LogicalSize::new(368.0, 200.0);
const AREA: Area = (
    LogicalPosition::new(100.0, 50.0),
    LogicalSize::new(1000.0, 700.0),
);

#[test]
fn a_window_inside_the_area_stays_where_it_is() {
    let at = LogicalPosition::new(300.0, 200.0);

    assert_eq!(clamp(at, SIZE, AREA), at);
}

#[test]
fn a_window_past_any_side_is_pulled_back_in() {
    assert_eq!(
        clamp(LogicalPosition::new(0.0, 200.0), SIZE, AREA),
        LogicalPosition::new(100.0, 200.0)
    );
    assert_eq!(
        clamp(LogicalPosition::new(900.0, 200.0), SIZE, AREA),
        LogicalPosition::new(732.0, 200.0)
    );
    assert_eq!(
        clamp(LogicalPosition::new(300.0, 0.0), SIZE, AREA),
        LogicalPosition::new(300.0, 50.0)
    );
    assert_eq!(
        clamp(LogicalPosition::new(300.0, 700.0), SIZE, AREA),
        LogicalPosition::new(300.0, 550.0)
    );
}

#[test]
fn a_window_larger_than_the_area_is_pinned_top_left() {
    let big = LogicalSize::new(2000.0, 1000.0);

    assert_eq!(
        clamp(LogicalPosition::new(500.0, 500.0), big, AREA),
        LogicalPosition::new(100.0, 50.0)
    );
}
