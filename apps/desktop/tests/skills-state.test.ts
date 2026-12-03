import test from "node:test";
import assert from "node:assert/strict";
import { coverage, placePicks, projectLines, toggleSkill, type SkillLibrary } from "../src/stores/settings/skills-state.ts";

const skills = [{ name: "crawl", description: "Crawl a site" }, { name: "map", description: "List URLs" }, { name: "scrape", description: "Scrape a page" }];
const library = (part: Partial<SkillLibrary> = {}): SkillLibrary => ({ name: "firecrawl", url: "https://git.example.com/tools/firecrawl.git", revision: "a3f91c2d00", skills, global: "None", projects: {}, chats: {}, ...part });

test("a pick covers all, some or none of a library", () => {
  assert.equal(coverage("All", skills), "all");
  assert.equal(coverage({ Only: ["crawl", "map", "scrape"] }, skills), "all");
  assert.equal(coverage({ Only: ["map"] }, skills), "some");
  assert.equal(coverage("None", skills), "none");
  assert.equal(coverage({ Only: [] }, skills), "none");
});

test("turning one skill off an All pick keeps the others", () => {
  assert.deepEqual(toggleSkill("All", "map", false, skills), { Only: ["crawl", "scrape"] });
  assert.deepEqual(toggleSkill({ Only: ["map"] }, "map", false, skills), "None");
  assert.deepEqual(toggleSkill("None", "scrape", true, skills), { Only: ["scrape"] });
  assert.deepEqual(toggleSkill({ Only: ["scrape"] }, "crawl", true, skills), { Only: ["crawl", "scrape"] });
});

test("the project sheet starts from the project's picks", () => {
  const writing = library({ name: "writing", global: "All" });
  const fc = library({ projects: { "acme/widget": { Only: ["map"] } } });
  const picks = placePicks([fc, writing], { kind: "project", project: "acme/widget" });
  assert.deepEqual(picks, { firecrawl: { Only: ["map"] }, writing: "None" });
  const [first, second] = projectLines([fc, writing], picks);
  assert.equal(first?.kind === "pick" && first.coverage, "some");
  assert.equal(first?.kind === "pick" && first.sub, "1 of 3 skills");
  assert.equal(second?.kind, "global");
});
