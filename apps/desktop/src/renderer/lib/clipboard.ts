import { windowOf } from "./popout.tsx";

/**
 * Copies text from the window `near` is shown in: the app window, or a tool window of its own (A-149). Only the window that has
 * the focus may write the clipboard, so a copy button in 对话's own window copies through that window, not the app window's.
 */
export async function copyText(text: string, near?: Node | null): Promise<boolean> {
  const view = windowOf(near);
  const doc = view.document;
  try {
    if (view.navigator.clipboard?.writeText) {
      await view.navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below.
  }
  try {
    const area = doc.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "true");
    area.style.position = "fixed";
    area.style.opacity = "0";
    doc.body.appendChild(area);
    area.select();
    const ok = doc.execCommand("copy");
    doc.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}
