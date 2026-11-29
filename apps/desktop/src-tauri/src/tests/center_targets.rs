use super::*;

#[test]
fn pending_is_kept_per_window_and_taken_once() {
    let pending = Pending::default();
    let project = Alone::Project {
        project: "org/site".into(),
    }
    .label();
    let run = CenterTarget::Projects {
        project: Some("org/site".into()),
        tile: Some("machines".into()),
        run: None,
    };

    pending.put(LABEL, CenterTarget::Settings);
    pending.put(&project, run.clone());

    assert_eq!(pending.take(&project), Some(run));
    assert_eq!(pending.take(&project), None);
    assert_eq!(pending.take(LABEL), Some(CenterTarget::Settings));
    assert_eq!(pending.take(LABEL), None);
}

#[test]
fn open_project_window_is_picked_unless_excluded_or_closed() {
    let site = Alone::Project {
        project: "org/site".into(),
    }
    .label();
    let docs = Alone::Project {
        project: "org/docs".into(),
    }
    .label();
    let open = [LABEL, site.as_str(), docs.as_str()];

    assert_eq!(
        open_project_label("org/site", None, open),
        Some(site.clone())
    );
    assert_eq!(
        open_project_label("org/site", Some(LABEL), open),
        Some(site.clone())
    );
    assert_eq!(
        open_project_label("org/site", Some(site.as_str()), open),
        None
    );
    assert_eq!(open_project_label("org/other", None, open), None);
    assert_eq!(open_project_label("", None, open), None);
}

#[test]
fn project_holding_picks_deepest_checkout_or_linked_worktree_main() {
    let places = [
        ("org/mono", "build-box", "/srv/mono"),
        ("org/web", "build-box", "/srv/mono/apps/web"),
        ("org/web", "gpu-box", "/work/web"),
    ];

    assert_eq!(
        beep_fleet::project_holding("build-box", "/srv/mono/apps/web/src", None, places),
        Some("org/web")
    );
    assert_eq!(
        beep_fleet::project_holding("build-box", "/srv/mono/crates/core", None, places),
        Some("org/mono")
    );
    assert_eq!(
        beep_fleet::project_holding(
            "build-box",
            "/srv/worktrees/web-fix",
            Some("/srv/mono/apps/web"),
            places
        ),
        Some("org/web")
    );
    assert_eq!(
        beep_fleet::project_holding("other-box", "/srv/mono/apps/web", None, places),
        None
    );
    assert_eq!(
        beep_fleet::project_holding("build-box", "", None, places),
        None
    );
}
