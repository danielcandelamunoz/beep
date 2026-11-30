import test from "node:test";
import assert from "node:assert/strict";
import { startDom } from "./start-react-env.ts";

test("Try again is usable after the issue fails to open a second time", async () => {
  const draft = { manifest: { version: 1, sender: "x", mesh: null, app: "desktop", app_version: "0.1", text: "", period: "today", since: 0, made_at: 0, machines: [], files: [{ path: "log.txt", bytes: 3 }] }, files: [{ path: "log.txt", text: "abc" }] };
  const { dom, close } = startDom(async cmd => {
    if (cmd === "report_collect") return draft;
    if (cmd === "report_send") return { reference: "R-1", gh: true };
    if (cmd === "report_issue_text") return "issue body";
    if (cmd === "report_issue") throw new Error("gh failed");
    return null;
  });
  const { act, fireEvent, screen, waitFor, cleanup } = await import("@testing-library/react");
  const { openReport } = await import("../src/screens/report/report.tsx");

  try {
    act(() => { openReport(dom.window.document.body); });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "It broke" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Collect" })); });
    await waitFor(() => screen.getByRole("button", { name: "Send" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Send" })); });
    await waitFor(() => assert.equal((screen.getByRole("button", { name: "Yes" }) as HTMLButtonElement).disabled, false));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Yes" })); });
    await waitFor(() => screen.getByRole("button", { name: "Try again" }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); });
    await waitFor(() => screen.getByRole("button", { name: "Try again" }));
    assert.equal((screen.getByRole("button", { name: "Try again" }) as HTMLButtonElement).disabled, false);
  } finally {
    cleanup();
    close();
  }
});
