// The attachment bar: names and sizes, the viewer for images, PDFs and text
// (AttachmentViewer.tsx), and Save, which puts the file in Downloads without
// replacing anything there.
import { For, Show, createResource, createSignal } from "solid-js";
import {
  type AttachmentInfo,
  type Preview,
  errorText,
  listAttachments,
  previewAttachment,
  saveAttachment,
} from "./api";
import { AttachmentViewer } from "./AttachmentViewer";

export function humanSize(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.ceil(n / 1024)} KB`;
  return `${n} bytes`;
}

export function Attachments(props: { message: number; onStatus: (s: string) => void }) {
  const [list] = createResource(() => props.message, listAttachments);
  const [viewing, setViewing] = createSignal<{ index: number; first: Preview } | null>(null);
  // The attachments the viewer steps through: real files, not Outlook items or links.
  const files = () => (list() ?? []).filter((a) => a.kind === "file");
  const [opening, setOpening] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal<string | null>(null);
  const [saveStatus, setSaveStatus] = createSignal("");

  const open = async (a: AttachmentInfo) => {
    setOpening(a.id);
    try {
      const p = await previewAttachment(props.message, a.id);
      if (p.kind === "none") {
        props.onStatus(`No preview for ${a.name}; use Save to open it in its own app.`);
      } else {
        if (saving() === null) setSaveStatus("");
        setViewing({ index: files().findIndex((f) => f.id === a.id), first: p });
      }
    } catch (e) {
      props.onStatus(`Couldn't open ${a.name}: ${errorText(e)}`);
    } finally {
      setOpening(null);
    }
  };

  const save = async (a: AttachmentInfo) => {
    setSaving(a.id);
    setSaveStatus(`Saving ${a.name}…`);
    let result: string;
    try {
      result = `Saved to ${await saveAttachment(props.message, a.id)}`;
    } catch (e) {
      result = `Couldn't save ${a.name}: ${errorText(e)}`;
    }
    setSaving(null);
    setSaveStatus(result);
    props.onStatus(result);
  };

  return (
    <>
      <Show when={list.error}>
        <div class="reading-attachments muted">Attachments unavailable: {errorText(list.error)}</div>
      </Show>
      <Show when={(list() ?? []).length > 0}>
        <ul class="reading-attachments" aria-label="Attachments">
          <For each={list()}>
            {(a) => (
              <li class="attachment" aria-busy={opening() === a.id || saving() === a.id}>
                <button
                  class="attachment-name"
                  title={`View ${a.name}`}
                  disabled={a.kind !== "file"}
                  onClick={() => open(a)}
                >
                  {a.name}
                  <span class="muted">
                    {a.kind === "item" ? " Outlook item" : a.kind === "reference" ? " Cloud link" : ` ${humanSize(a.size)}`}
                  </span>
                </button>
                <Show when={a.kind === "file"}>
                  <button class="attachment-save" aria-label={`Save ${a.name}`} title={`Save ${a.name} to Downloads`} disabled={saving() !== null} onClick={() => save(a)}>
                    Save
                  </button>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={viewing()}>
        {(v) => (
          <AttachmentViewer
            message={props.message}
            files={files()}
            index={v().index}
            first={v().first}
            onIndex={(index) => setViewing({ ...v(), index })}
            onSave={save}
            saving={saving() !== null}
            saveStatus={saveStatus()}
            onClose={() => setViewing(null)}
          />
        )}
      </Show>
    </>
  );
}
