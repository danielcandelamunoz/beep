import { useLayoutEffect, useRef, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { invoke } from "../../ui/tauri.ts";
import { Button, ChipToggle, NO_AUTO, SheetHead, Spinner } from "../../ui/kit.tsx";
import { openSheet } from "../../ui/parts.tsx";
import { openMenu } from "../../ui/menu.tsx";
import { FolderField, pickFolder } from "./folderbrowser.tsx";
import { cleanError, projectsIn } from "../../stores/addproject/importproject-state.ts";
import { canCreate, creatingText, folderOn, folderTail, goesText, landedLines, pickHost, projectFolders, shownName, startForm, toggleMachine, type Created, type Forge, type NewProjectForm } from "../../stores/addproject/newproject-state.ts";
import type { ProjectRow } from "../../stores/project/projects-state.ts";

interface NewViewProps {
  forges: Forge[] | undefined; loadError: string | null; form: NewProjectForm; machines: readonly { id: string; name: string; online: boolean }[]; defaults: ReadonlyMap<string, string>;
  creating: boolean; error: string | null; created: Created | null; hostError: string | null;
  name(value: string): void; host(value: string | null): void; owner(event: ReactMouseEvent<HTMLButtonElement>): void; privacy(value: boolean): void; machine(id: string): void; folder(id: string, folder: string): void;
  submit(): void; back(): void; close(): void; clone(url: string): void;
}
function Fields(p: NewViewProps) {
  const input = useRef<HTMLInputElement>(null), list = p.forges ?? [], owners = list.find(f => f.host === p.form.host)?.owners ?? [];
  const note = goesText(p.form), tail = folderTail(p.form);
  useLayoutEffect(() => { const field = input.current; if (field) { field.focus(); field.setSelectionRange(field.value.length, field.value.length); } }, []);
  return <><div className="am-label">Name</div><div className="am-line"><input ref={input} className="ip-field" type="text" placeholder="my-project" {...NO_AUTO} aria-label="Name" value={p.form.name} onChange={e => p.name(e.currentTarget.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); p.submit(); } }} /></div>
    <div className="am-sub">{list.length ? "Create with a connected GitHub, Forgejo or Gitea account, or keep it local." : "Connect GitHub or add a Forgejo/Gitea token in Settings > Credentials to create a remote repository."}</div>
    <div className="am-label">Repository on</div><div className="am-line"><div className="dchips">{list.map(forge => <ChipToggle key={forge.host} label={forge.github ? "GitHub" : forge.host} selected={p.form.host === forge.host} onToggle={() => p.host(forge.host)} />)}<ChipToggle label="Local only" selected={p.form.host === null} onToggle={() => p.host(null)} /></div></div>
    {p.loadError && <div className="am-msg bad">{p.loadError}</div>}{p.hostError && <div className="am-msg bad">{p.hostError}</div>}
    {p.form.host !== null && owners.length > 0 && <div className="am-line np-repository">
      <div role="group" aria-labelledby="np-owner-label"><div id="np-owner-label" className="am-label">Account or organization</div><Button onClick={p.owner} title={p.form.owner}>{p.form.owner}</Button></div>
      <div role="group" aria-labelledby="np-visibility-label"><div id="np-visibility-label" className="am-label">Visibility</div><div className="dchips"><ChipToggle label="Private" selected={p.form.isPrivate} onToggle={() => p.privacy(true)} /><ChipToggle label="Public" selected={!p.form.isPrivate} onToggle={() => p.privacy(false)} /></div></div>
    </div>}
    <div className="am-label">Machines</div>{p.machines.length ? <div className="am-line"><div className="dchips">{p.machines.map(machine => <ChipToggle key={machine.id} label={machine.name} selected={p.form.machines.includes(machine.id)} onToggle={() => p.machine(machine.id)} />)}</div></div> : <div className="am-sub">None of your machines is online.</div>}
    {p.form.machines.length > 0 && <><div className="am-label">Folders</div>{p.form.machines.map(id => { const name = p.machines.find(machine => machine.id === id)?.name ?? id; return <div className="am-line np-folder" key={id}><span className="np-m" title={name}>{name}</span><FolderField machine={id} value={folderOn(p.form, id, p.defaults)} label={`Folder on ${name}`} placeholder="The machine's projects folder" disabled={false} change={folder => p.folder(id, folder)} enter={p.submit} /><Button look="quiet" onClick={() => void pickFolder({ machine: id, start: folderOn(p.form, id, p.defaults) || null, heading: `Choose a folder on ${name}` }).then(listing => { if (listing) p.folder(id, listing.path); })}>Choose…</Button><span className="np-to" title={tail}>{tail}</span></div>; })}</>}
    {note && <div className="am-sub ip-to">{note}</div>}{p.error && <div className="am-msg bad">{p.error}</div>}<div className="am-line ip-foot"><Button look="primary" className="ip-go" disabled={!canCreate(p.form) || !!p.hostError} onClick={p.submit}>Create</Button><Button look="quiet" onClick={p.back}>Back</Button></div></>;
}
function NewProjectView(p: NewViewProps) {
  const names = p.form.machines.map(id => p.machines.find(machine => machine.id === id)?.name ?? id);
  const made = p.created, first = made?.imported[0];
  return <><SheetHead title="New project" />{p.forges === undefined ? <div className="am-wait"><Spinner /></div> : p.creating ? <div className="am-wait"><Spinner />{creatingText(p.form, names)}</div> : made ? <><div className="am-done"><span className="ddot" /><b>{shownName(p.form)} created</b></div>{first && landedLines(made.imported).map((line, index) => <div className="am-sub" key={index}>{line}</div>)}{made.failed.map((failure, index) => <div className="am-msg bad" key={index}>{failure.machine_name}: {failure.why}</div>)}{first ? <Button look="primary" onClick={p.close}>Open project</Button> : <div className="am-line"><Button look="primary" onClick={() => p.clone(made.url)}>Clone…</Button><Button look="quiet" onClick={p.close}>Close</Button></div>}</> : <Fields {...p} />}</>;
}

/// What the window hands the sheet.
interface NewProjectOptions {
  /// The machines Home lists.
  machines?: readonly { id: string; name: string; online: boolean; can_host?: boolean }[];
  /// Runs with where it landed first, once the sheet closes on it.
  onDone?: (project: ProjectRow) => void;
  /// Back to the Add a project sheet.
  onBack?: () => void;
  /// Opens the Import a project sheet with the repository filled in, when no
  /// machine got it.
  onClone?: (repo: string) => void;
}

let root: HTMLDivElement | null = null, opts: NewProjectOptions = {}, close: (() => void) | null = null;
/// undefined while read.
let forges: Forge[] | undefined;
let loadError: string | null = null;
let form: NewProjectForm = startForm([], undefined);
let creating = false, error: string | null = null, created: Created | null = null;
/// Which opening of the sheet this is: a create still running when it closed
/// reports to no later one.
let opening = 0;
let view: ((content: ReactNode) => void) | null = null;
/// Each machine's Projects in folder, by id, once read.
const defaults = new Map<string, string>();

const online = () => (opts.machines || []).filter(m => m.online);

export function openNewProject(options: NewProjectOptions = {}) {
  if (root) return;
  opening++;
  opts = { ...options, machines: options.machines?.filter(m => m.can_host !== false) };
  forges = undefined;
  loadError = null;
  form = startForm([], online()[0]?.id);
  creating = false;
  error = null;
  created = null;
  defaults.clear();
  ({ root, close, render: view } = openSheet("New project", "am-sheet ip-sheet np-sheet", { onClose: closed }));
  draw();
  const mine = opening;
  for (const machine of online()) {
    void projectsIn(invoke, machine.id).then(folder => {
      if (mine !== opening || !root) return;
      defaults.set(machine.id, folder);
      draw();
    });
  }
  invoke<Forge[]>("project_forges")
    .then(got => {
      if (mine !== opening || !root) return;
      forges = got;
      form = { ...startForm(got, form.machines[0]), name: form.name };
    }, e => { if (mine === opening && root) { forges = []; loadError = cleanError(String(e)); } })
    .finally(() => { if (mine === opening && root) draw(); });
}

/// Closes the sheet; a project made by then opens. One still being made
/// opens once it is in.
function closeNewProject() {
  close?.();
}

function closed() {
  view = null;
  root = close = null;
  if (created?.imported[0]) opts.onDone?.(created.imported[0]);
}

async function submit() {
  if (creating || !canCreate(form)) return;
  creating = true;
  error = null;
  draw();
  const mine = opening, then = opts.onDone;
  const repository = form.host === null ? null : { host: form.host, owner: form.owner, private: form.isPrivate };

  try {
    const made = await invoke<Created>("create_project", { name: form.name.trim(), repository, machineIds: form.machines, folders: projectFolders(form, defaults) });

    if (mine !== opening || !root) {
      if (made.imported[0]) then?.(made.imported[0]);
      return;
    }

    created = made;
  } catch (e) {
    if (mine !== opening || !root) {
      console.warn("creating a project:", e);
      return;
    }

    error = cleanError(String(e));
  }

  creating = false;
  if (root) draw();
}

const hostError = () => (forges ?? []).find(f => f.host === form.host && !f.owners.length)?.error ?? null;
function setForm(next: NewProjectForm) { form = next; error = null; draw(); }
function draw() {
  if (!view) return;
  const current = view;
  flushSync(() => current(<NewProjectView
    forges={forges} loadError={loadError} form={form} machines={online()} defaults={defaults} creating={creating} error={error} created={created} hostError={hostError()}
    name={(name: string) => setForm({ ...form, name })}
    host={(host: string | null) => setForm(pickHost(form, forges ?? [], host))}
    owner={(event: ReactMouseEvent<HTMLButtonElement>) => {
      const anchor = event.currentTarget;
      openMenu(event.nativeEvent, "Owner", (forges ?? []).find(f => f.host === form.host)?.owners.map(owner => ({ label: owner, on: () => { setForm({ ...form, owner }); if (anchor.isConnected) anchor.focus(); } })) ?? []);
    }}
    privacy={(isPrivate: boolean) => setForm({ ...form, isPrivate })}
    machine={(id: string) => setForm(toggleMachine(form, id))} submit={() => void submit()}
    folder={(id: string, folder: string) => setForm({ ...form, folders: { ...form.folders, [id]: folder } })}
    back={() => { closeNewProject(); opts.onBack?.(); }} close={closeNewProject}
    clone={(url: string) => { closeNewProject(); opts.onClone?.(url); }}
  />));
}
