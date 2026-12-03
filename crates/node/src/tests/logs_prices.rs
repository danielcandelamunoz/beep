use super::*;

#[test]
fn models_are_found_by_the_names_agents_give() {
    let input = |name: &str| price(name).map(|p| p.input);
    assert!(input("claude-opus-5-5").is_some());
    assert_eq!(input("claude-sonnet-5-5[1m]"), input("claude-sonnet-5-5"));
    assert_eq!(
        input("openrouter:anthropic/claude-sonnet-5.5"),
        input("claude-sonnet-5-5")
    );
    assert_eq!(input("openai/GPT-6-Luna"), input("gpt-6-luna"));
    assert_eq!(input("claude-opus-9"), None);
    assert_eq!(input("<synthetic>"), None);
}
