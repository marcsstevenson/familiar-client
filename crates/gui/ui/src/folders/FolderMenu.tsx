// Actions on the folder that opened the menu, including from its pinned row.
import { ActionIcon } from "../ActionIcon";
import { For, Show, createSignal, onMount } from "solid-js";
import { isCommandError, run } from "../api";
import type { FolderRow } from "../../../../../bindings/commands";
import { notify } from "../state";
import { isGmail } from "./providers";

/** The colours `fam folder color` takes; each has a token in styles/tokens.css. */
export const FOLDER_COLOURS = ["red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", "grey"];

type Mode = "menu" | "rename" | "delete";

export function MarkAllReadItem(props: { folders: FolderRow[]; label: string; onClose: () => void; onChanged: () => void }) {
  async function markAllRead() {
    // Keep the targets after the menu closes, including each account's localised Inbox path.
    const folders = props.folders.map(({ id, path, account }) => ({ id, path, account }));
    const label = props.label;
    props.onClose();
    try {
      for (const folder of folders) {
        let after: string | undefined;
        do {
          const page = await run("mail.list", { folder: folder.path, account: folder.account, unread: true, limit: 500, after });
          if (page.folders.length !== 1 || page.folders[0]?.folder_id !== folder.id) {
            throw new Error("The folder changed. Open its menu again to mark it as read.");
          }
          const messages = page.messages.map((m) => m.id);
          if (messages.length) await run("mail.read", { messages });
          after = page.next ?? undefined;
        } while (after);
      }
      notify(`Marked all messages in ${label} as read`);
    } catch (e) {
      notify(isCommandError(e) ? e.message : String(e), true);
    } finally {
      props.onChanged();
    }
  }
  return <button role="menuitem" disabled={!props.folders.some((f) => f.unread > 0)} onClick={markAllRead}>Mark all as read</button>;
}

export function FolderMenu(props: { folder: FolderRow; x: number; y: number; onClose: () => void; onChanged: () => void }) {
  // A copy: the menu closes (and its props go stale) before a command runs.
  const folder = { ...props.folder };
  const [mode, setMode] = createSignal<Mode>("menu");
  const [name, setName] = createSignal(folder.name);
  const builtIn = () => folder.well_known != null;
  const target = () => ({ folder: folder.path, account: folder.account });
  let box!: HTMLElement;

  onMount(() => {
    // Keep the menu inside the window.
    const r = box.getBoundingClientRect();
    if (mode() === "menu") {
      box.style.left = `${Math.max(4, Math.min(props.x, window.innerWidth - r.width - 4))}px`;
      box.style.top = `${Math.max(4, Math.min(props.y, window.innerHeight - r.height - 4))}px`;
    }
    box.querySelector<HTMLElement>("button, input")?.focus();
  });

  async function act(label: string, job: () => Promise<unknown>) {
    props.onClose();
    try {
      await job();
      notify(label);
      props.onChanged();
    } catch (e) {
      notify(isCommandError(e) ? e.message : String(e), true);
    }
  }

  const togglePin = () =>
    act(folder.pinned ? `Unpinned ${folder.name}` : `Pinned ${folder.name}`, () =>
      run(folder.pinned ? "folder.unpin" : "folder.pin", target()),
    );
  const colour = (c: string | null) =>
    act(c ? `${folder.name} is ${c}` : `${folder.name} has no colour`, () =>
      run("folder.color", { ...target(), color: c ?? "none" }),
    );
  const rename = () => {
    const n = name().trim();
    if (!n || n === folder.name) return props.onClose();
    void act(`Renamed ${folder.name} to ${n}`, () => run("folder.rename", { ...target(), name: n }));
  };
  const gmail = isGmail(folder.account);
  const remove = () =>
    act(gmail ? `Deleted the label ${folder.name}` : `Moved ${folder.name} to Deleted Items`, () =>
      run("folder.delete", target()),
    );

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      props.onClose();
    } else if (mode() === "menu" && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      const items = [...box.querySelectorAll<HTMLElement>("[role=menuitem]:enabled")];
      const i = items.indexOf(document.activeElement as HTMLElement);
      const next = (i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    }
  };

  return (
    <div
      class="folder-menu-backdrop"
      role="dialog"
      aria-label={`Folder ${folder.name}`}
      classList={{ modal: mode() !== "menu" }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if (e.target === e.currentTarget) props.onClose();
      }}
      onKeyDown={onKeyDown}
    >
      <Show when={mode() === "menu"}>
        <div class="folder-menu" role="menu" ref={(el) => (box = el)} style={{ left: `${props.x}px`, top: `${props.y}px` }}>
          <button role="menuitem" onClick={togglePin}>
            {folder.pinned ? "Unpin" : "Pin below All inboxes"}
          </button>
          <MarkAllReadItem folders={[folder]} label={folder.name} onClose={props.onClose} onChanged={props.onChanged} />
          <div class="folder-menu-colours" role="group" aria-label="Colour">
            <For each={FOLDER_COLOURS}>
              {(c) => (
                <button
                  role="menuitem"
                  class="folder-swatch"
                  classList={{ current: folder.color === c }}
                  style={{ background: `var(--folder-${c})` }}
                  title={c}
                  aria-label={`Colour ${c}`}
                  onClick={() => colour(c)}
                />
              )}
            </For>
            <button
              role="menuitem"
              class="folder-swatch none"
              classList={{ current: !folder.color }}
              title="No colour"
              aria-label="No colour"
              onClick={() => colour(null)}
            />
          </div>
          <Show when={!builtIn()}>
            <button role="menuitem" onClick={() => setMode("rename")}>Rename…</button>
            <button role="menuitem" class="danger" onClick={() => setMode("delete")}>Delete…</button>
          </Show>
        </div>
      </Show>
      <Show when={mode() === "rename"}>
        <form
          class="folder-dialog"
          ref={(el) => (box = el)}
          onSubmit={(e) => {
            e.preventDefault();
            rename();
          }}
        >
          <label>
            Rename {folder.account} / {folder.path} to
            <input value={name()} onInput={(e) => setName(e.currentTarget.value)} ref={(el) => setTimeout(() => {
              el.focus();
              el.select();
            })} />
          </label>
          <div class="dialog-actions">
            <button type="button" onClick={props.onClose}>Cancel</button>
            <button type="submit" class="primary"><ActionIcon name="edit" /> Rename</button>
          </div>
        </form>
      </Show>
      <Show when={mode() === "delete"}>
        <div class="folder-dialog" role="alertdialog" aria-label="Delete folder" ref={(el) => (box = el)}>
          <Show
            when={gmail}
            fallback={
              <p>
                Delete <strong>{folder.name}</strong> from {folder.account}? It moves to Deleted Items with
                everything in it{folder.total > 0 ? ` (${folder.total.toLocaleString()} messages here)` : ""}.
              </p>
            }
          >
            <p>
              Delete the Gmail label <strong>{folder.name}</strong>? Gmail deletes it for good and can't undo
              it. Its mail{folder.total > 0 ? ` (${folder.total.toLocaleString()} messages)` : ""} stays in All
              Mail and any other labels it has.
            </p>
          </Show>
          <div class="dialog-actions">
            <button type="button" onClick={props.onClose} ref={(el) => setTimeout(() => el.focus())}>
              Cancel
            </button>
            <button type="button" class="danger-fill" onClick={remove}><ActionIcon name="trash" /> Delete</button>
          </div>
        </div>
      </Show>
    </div>
  );
}
