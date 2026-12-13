import { useState, type ReactNode } from "react";
import { Autocomplete, useFilter } from "react-aria-components/Autocomplete";
import { Header } from "react-aria-components/Header";
import { Input } from "react-aria-components/Input";
import { SearchField } from "react-aria-components/SearchField";
import { NO_AUTO } from "./kit.tsx";
import { Menu, MenuItem, MenuSection } from "react-aria-components/Menu";
import { Separator } from "react-aria-components/Separator";
import { Icon } from "./icons.tsx";
import type { MenuItem as Item, MenuLine } from "./menu.tsx";

/// Lines past which the menu offers a search field.
const SEARCH_FROM = 12;

/// The menu of `items`; lines are numbered in order, as `menuLines` counts them.
export function ContextMenu({ title, subtitle, items, choose }: { title: string; subtitle?: string; items: readonly Item[]; choose(index: number): void }) {
  const [query, setQuery] = useState("");
  const { contains } = useFilter({ sensitivity: "base" });
  const searchable = items.reduce((count, item) => count + (item.kind === "section" ? item.items.length : item.kind === "separator" ? 0 : 1), 0) > SEARCH_FROM;
  const hasIcons = items.some(item => item.kind === "section" ? item.items.some(line => !!line.icon) : item.kind !== "separator" && !!item.icon);
  let next = 0;
  const line = (item: MenuLine) => {
    const id = String(next++);
    const toggle = item.kind === "toggle";
    const warn = !toggle && item.warn;
    const disabled = !toggle && !!item.disabled;
    const sub = !toggle && !!item.sub;
    const cls = [warn ? "warn" : "", sub ? "sub" : ""].filter(Boolean).join(" ");
    const detail = !toggle ? item.detail : undefined;
    const tag = !toggle ? item.tag : undefined;
    const chevron = !toggle && !!item.chevron;
    return <MenuItem id={id} key={id} textValue={item.label} isDisabled={disabled} className={cls}>
      {hasIcons && <span className="cc-menu-ic" aria-hidden="true">{item.icon ? <Icon name={item.icon} size={14} /> : null}</span>}
      <span className="cc-menu-lbl">{item.label}</span>
      {(toggle || detail || tag || chevron) && <span className="cc-menu-end">
        {detail && <span className="cc-menu-detail" aria-hidden="true">{detail}</span>}
        {tag && <>{" "}<span className="cc-menu-tag">{tag}</span></>}
        {chevron && <span className="cc-menu-chev" aria-hidden="true"><Icon name="chev" size={11} /></span>}
        {toggle && <span className="cc-menu-sw" aria-hidden="true" />}
      </span>}
    </MenuItem>;
  };

  // Toggles sit in sections of their own, so only they read as checkboxes.
  const runs = (lines: readonly MenuLine[], label: string | null, at: string) => toggleRuns(lines).map((run, i) => {
    const toggles = run[0].kind === "toggle";
    const first = next;
    const checked = run.flatMap((item, k) => item.kind === "toggle" && item.checked ? [String(first + k)] : []);
    const header = label !== null && i === 0;
    return <MenuSection key={`${at}:${i}`} aria-label={label !== null && !header ? label : undefined} selectionMode={toggles ? "multiple" : "none"} selectedKeys={toggles ? checked : undefined}>
      {header ? <Header className="lbl">{label}</Header> : null}
      {run.map(line)}
    </MenuSection>;
  });

  const body: ReactNode[] = [];
  let loose: MenuLine[] = [];
  const flush = () => {
    if (loose.some(item => item.kind === "toggle")) body.push(...runs(loose, null, `loose:${body.length}`));
    else body.push(...loose.map(line));
    loose = [];
  };
  items.forEach((item, at) => {
    if (item.kind === "section" || item.kind === "separator") flush();
    // Rules split groups that a search no longer shows whole.
    if (item.kind === "separator") { if (!searchable || !query) body.push(<Separator key={`rule:${at}`} />); }
    else if (item.kind === "section") { if (item.items.length) body.push(...runs(item.items, item.label, `section:${at}`)); }
    else loose.push(item);
  });
  flush();

  const head = <div className="cc-menu-head"><span className="lbl">{title}</span>{subtitle && <small>{subtitle}</small>}</div>;
  const menu = (focus: boolean) => <Menu aria-label={title} autoFocus={focus ? "first" : undefined} onAction={key => choose(Number(key))} renderEmptyState={() => <span className="cc-menu-none">No matches</span>}>{body}</Menu>;
  if (!searchable) return <>{head}{menu(true)}</>;

  return <>{head}<Autocomplete inputValue={query} onInputChange={setQuery} filter={contains}>
    <SearchField className="cc-menu-find" aria-label={`Search ${title}`} autoFocus><Input placeholder="Search" {...NO_AUTO} /></SearchField>
    {menu(false)}
  </Autocomplete></>;
}

/// `lines` split where they turn from actions to toggles or back.
function toggleRuns(lines: readonly MenuLine[]) {
  const runs: MenuLine[][] = [];
  for (const item of lines) {
    const last = runs.at(-1);
    if (last && (last[0].kind === "toggle") === (item.kind === "toggle")) last.push(item);
    else runs.push([item]);
  }
  return runs;
}
