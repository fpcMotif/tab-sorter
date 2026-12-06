import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_PREFS } from "@tab-sorter/core/types";

import App from "./App";

const mocks = vi.hoisted(() => ({
  getPopupData: vi.fn(),
  getSelectedTabs: vi.fn(),
  getAllWindowsExtract: vi.fn(),
  requestMutation: vi.fn(),
}));

vi.mock("@/lib/window-queries", () => ({
  getPopupData: mocks.getPopupData,
  getSelectedTabs: mocks.getSelectedTabs,
  getAllWindowsExtract: mocks.getAllWindowsExtract,
}));

vi.mock("@/lib/runtime", () => ({
  requestMutation: mocks.requestMutation,
}));

function popupData(totalTabs: number, canUndo = false, windowCount = 1) {
  return {
    windowId: 42,
    domainGroups: [],
    prefs: DEFAULT_PREFS,
    tabs: [],
    totalTabs,
    duplicateCount: 0,
    windowCount,
    canUndo,
    recoveryRequired: false,
  };
}

describe("popup mutation routing", () => {
  beforeEach(() => {
    mocks.getPopupData.mockReset();
    mocks.getSelectedTabs.mockReset();
    mocks.getAllWindowsExtract.mockReset();
    mocks.requestMutation.mockReset();
  });

  it("keeps Undo visible for a one-tab window", async () => {
    mocks.getPopupData.mockResolvedValue(popupData(1, true));

    render(<App />);

    expect(await screen.findByRole("button", { name: /undo/i })).toBeVisible();
  });

  it("sends the viewed window id with a mutation intent", async () => {
    mocks.getPopupData.mockResolvedValue(popupData(2));
    mocks.requestMutation.mockResolvedValue({
      type: "tidy",
      changed: false,
      moved: 0,
      grouped: 0,
      groupsCreated: 0,
      createdGroups: [],
    });

    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /tidy this window/i }));

    await waitFor(() => {
      expect(mocks.requestMutation).toHaveBeenCalledWith({ type: "tidy", windowId: 42 });
    });
  });

  it("offers recovery and blocks a new mutation while recovery is pending", async () => {
    mocks.getPopupData.mockResolvedValue({
      ...popupData(2, true),
      recoveryRequired: true,
    });

    render(<App />);

    expect(await screen.findByRole("button", { name: /recover/i })).toBeVisible();
    expect(screen.getByRole("button", { name: /tidy this window/i })).toBeDisabled();
  });

  it("reloads and offers recovery after a mutation fails mid-change", async () => {
    mocks.getPopupData.mockResolvedValueOnce(popupData(2)).mockResolvedValue({
      ...popupData(2, true),
      recoveryRequired: true,
    });
    mocks.requestMutation.mockRejectedValue(
      Object.assign(new Error("No tab with id: 5."), { code: "INTERNAL_ERROR" }),
    );

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /tidy this window/i }));

    expect(await screen.findByRole("button", { name: /recover/i })).toBeVisible();
    expect(screen.getByRole("button", { name: /tidy this window/i })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(/press recover/i);
  });

  it("hides the scope toggle when only one window is open", async () => {
    mocks.getPopupData.mockResolvedValue(popupData(3, false, 1));

    render(<App />);
    await screen.findByRole("button", { name: /tidy this window/i });

    expect(screen.queryByRole("button", { name: "All windows" })).toBeNull();
  });

  it("shows the scope toggle when more than one window is open", async () => {
    mocks.getPopupData.mockResolvedValue(popupData(3, false, 2));

    render(<App />);

    expect(await screen.findByRole("button", { name: "All windows" })).toBeVisible();
    expect(screen.getByRole("button", { name: "This window" })).toBeVisible();
  });

  it("shows each site's favicon, and names non-web buckets in words", async () => {
    mocks.getPopupData.mockResolvedValue({
      ...popupData(3),
      domainGroups: [
        { domain: "github.com", count: 2, tabIds: [1, 2] },
        { domain: "(chrome)", count: 1, tabIds: [3] },
      ],
      tabs: [
        { id: 1, url: "https://github.com/org/repo", title: "Repo", index: 0, pinned: false },
        { id: 2, url: "https://github.com/org/pr", title: "PR", index: 1, pinned: false },
        { id: 3, url: "chrome://settings", title: "Settings", index: 2, pinned: false },
      ],
    });

    const { container } = render(<App />);
    const githubRow = await screen.findByRole("button", { name: /from github\.com/i });

    expect(githubRow.querySelector("img")).toHaveAttribute(
      "src",
      `${location.origin}/_favicon/?pageUrl=${encodeURIComponent("https://github.com/org/repo")}&size=32`,
    );
    expect(screen.getByRole("button", { name: /from Chrome pages/i })).toBeVisible();
    expect(container.querySelector(".domain-row .dot")).toBeNull();
  });

  it("lazily loads cross-window domain counts when switched to all windows", async () => {
    mocks.getPopupData.mockResolvedValue(popupData(3, false, 2));
    mocks.getAllWindowsExtract.mockResolvedValue({
      domainGroups: [{ domain: "github.com", count: 5, tabIds: [1, 2, 3, 4, 5] }],
      tabs: [],
      windowCount: 2,
    });

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "All windows" }));

    expect(await screen.findByText("github.com")).toBeVisible();
    expect(screen.getByText("5")).toBeVisible();
    expect(mocks.getAllWindowsExtract).toHaveBeenCalledTimes(1);
  });

  it("summarizes an all-windows extract and offers the new window without auto-closing", async () => {
    mocks.getPopupData.mockResolvedValue(popupData(3, false, 2));
    mocks.getAllWindowsExtract.mockResolvedValue({
      domainGroups: [{ domain: "github.com", count: 5, tabIds: [1, 2, 3, 4, 5] }],
      tabs: [],
      windowCount: 2,
    });
    mocks.requestMutation.mockResolvedValue({
      type: "extract",
      changed: true,
      moved: 5,
      windowsAffected: 2,
      newWindowId: 900,
    });
    const close = vi.spyOn(window, "close").mockImplementation(() => {});

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "All windows" }));
    fireEvent.click(await screen.findByRole("button", { name: /github\.com/i }));

    expect(
      await screen.findByText(/Moved 5 tabs from 2 windows into a new window\./i),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: /show new window/i })).toBeVisible();
    expect(mocks.requestMutation).toHaveBeenCalledWith(
      expect.objectContaining({ type: "extract", windowId: 42, scope: "all" }),
    );
    expect(close).not.toHaveBeenCalled();
  });

  it("shows the named block message when another window needs recovery", async () => {
    mocks.getPopupData.mockResolvedValue(popupData(3, false, 2));
    mocks.getAllWindowsExtract.mockResolvedValue({
      domainGroups: [{ domain: "github.com", count: 2, tabIds: [1, 2] }],
      tabs: [],
      windowCount: 2,
    });
    mocks.requestMutation.mockRejectedValue(
      Object.assign(new Error("The window showing “CI · Actions” has an unfinished change."), {
        code: "RECOVERY_REQUIRED",
      }),
    );

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "All windows" }));
    fireEvent.click(await screen.findByRole("button", { name: /github\.com/i }));

    expect(await screen.findByText(/CI · Actions/)).toBeVisible();
  });

  it("defaults to all windows when the current window is trivial but others are open", async () => {
    mocks.getPopupData.mockResolvedValue(popupData(1, false, 3));
    mocks.getAllWindowsExtract.mockResolvedValue({
      domainGroups: [{ domain: "github.com", count: 4, tabIds: [1, 2, 3, 4] }],
      tabs: [],
      windowCount: 3,
    });

    render(<App />);

    await waitFor(() => expect(mocks.getAllWindowsExtract).toHaveBeenCalled());
    expect(await screen.findByText("github.com")).toBeVisible();
  });

  it("arms duplicate closing on the first press and executes on the second", async () => {
    mocks.getPopupData.mockResolvedValue({
      ...popupData(4),
      duplicateCount: 2,
    });
    mocks.requestMutation.mockResolvedValue({
      type: "dedupe",
      changed: true,
      closed: 2,
    });

    render(<App />);
    const dedupeButton = await screen.findByRole("button", { name: /^Close 2 duplicates$/i });

    fireEvent.click(dedupeButton);
    expect(mocks.requestMutation).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /^Close 2 duplicates\?$/i })).toHaveAttribute(
      "aria-describedby",
      "armed-hint",
    );

    fireEvent.click(dedupeButton);
    await waitFor(() => {
      expect(mocks.requestMutation).toHaveBeenCalledWith({ type: "dedupe", windowId: 42 });
    });
  });

  it("marks opaque dark-perimeter favicons as dark-tile for dark-mode contrast", async () => {
    mocks.getPopupData.mockResolvedValue({
      ...popupData(2),
      domainGroups: [{ domain: "x.com", count: 2, tabIds: [1, 2] }],
      tabs: [
        { id: 1, url: "https://x.com/home", title: "X", index: 0, pinned: false },
        { id: 2, url: "https://x.com/explore", title: "Explore", index: 1, pinned: false },
      ],
    });

    const darkPixels = new Uint8ClampedArray(16 * 16 * 4);
    for (let index = 0; index < darkPixels.length; index += 4) {
      darkPixels[index] = 8;
      darkPixels[index + 1] = 8;
      darkPixels[index + 2] = 8;
      darkPixels[index + 3] = 255;
    }
    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
      getImageData: () => ({ data: darkPixels }),
    } as unknown as CanvasRenderingContext2D);
    const toDataUrlSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "toDataURL")
      .mockReturnValue("data:image/png;base64,darktile");

    try {
      render(<App />);
      const row = await screen.findByRole("button", { name: /from x\.com/i });
      const img = row.querySelector("img");
      if (img === null) {
        throw new Error("expected favicon img");
      }
      Object.defineProperty(img, "naturalWidth", { configurable: true, value: 16 });
      Object.defineProperty(img, "naturalHeight", { configurable: true, value: 16 });

      fireEvent.load(img);

      expect(img).toHaveAttribute("data-ink", "dark-tile");
    } finally {
      getContextSpy.mockRestore();
      toDataUrlSpy.mockRestore();
    }
  });
});
