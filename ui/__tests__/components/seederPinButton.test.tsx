/**
 * @jest-environment jsdom
 */
// TEMPORARY: goes with electron/seeder, see bitcoinbrisbane/lbry-desktop#814.
import * as React from "react";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";

jest.mock("component/button", () => {
  const MockReact = require("react");
  return {
    __esModule: true,
    default: (props: any) =>
      MockReact.createElement(
        "button",
        { onClick: props.onClick, disabled: props.disabled, title: props.title },
        props.label
      ),
  };
});

import SeederPinButton from "../../component/seederPinButton/view";

const SD = "cd".repeat(48);
const claim = { value: { source: { sd_hash: SD } } };

function makeApi(
  state: { running?: boolean; enabled?: boolean; pinned?: string[]; jobs?: any[] } = {},
  overrides: any = {}
): any {
  return {
    getSettings: jest
      .fn()
      .mockResolvedValue({ enabled: state.enabled ?? true, maxBytes: 1, running: state.running ?? true }),
    pinned: jest.fn().mockResolvedValue((state.pinned || []).map((sd_hash) => ({ sd_hash, blobs: 1, bytes: 1 }))),
    pinJobs: jest.fn().mockResolvedValue(state.jobs || []),
    pin: jest.fn().mockResolvedValue({ sd_hash: SD, state: "running" }),
    unpin: jest.fn().mockResolvedValue("Unpinned"),
    ...overrides,
  };
}

async function renderIt(api: any, c: any = claim) {
  const view = render(<SeederPinButton claim={c} api={api} idleMs={100000} busyMs={100000} />);
  await act(async () => {});
  return view;
}

describe("SeederPinButton", () => {
  it("shows nothing without a seeder, or for a claim with no stream", async () => {
    const none = await renderIt(makeApi({ running: false }));
    expect(none.container.textContent).toBe("");
    none.unmount();
    const noStream = await renderIt(makeApi(), { value: {} });
    expect(noStream.container.textContent).toBe("");
    const noClaim = await renderIt(makeApi(), null);
    expect(noClaim.container.textContent).toBe("");
  });

  it("is not shown when the seeder is turned off (it is not running then)", async () => {
    const api = makeApi({ running: false });
    api.getSettings = jest
      .fn()
      .mockResolvedValue({ enabled: true, maxBytes: 1, running: false, disabled: true, forcedOff: false });
    const view = await renderIt(api);
    expect(view.container.textContent).toBe("");
  });

  it("is disabled, and says why, while seeding is off", async () => {
    const api = makeApi({ enabled: false });
    await renderIt(api);
    const button = screen.getByText("Keep available") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toMatch(/Help seed LBRY content/);
    expect(api.pinned).not.toHaveBeenCalled();
  });

  it("pins the stream's sd_hash when clicked", async () => {
    const api = makeApi();
    await renderIt(api);
    fireEvent.click(screen.getByText("Keep available"));
    await waitFor(() => expect(api.pin).toHaveBeenCalledWith(SD));
  });

  it("shows the progress while the pin runs, and cannot be clicked", async () => {
    const api = makeApi({ jobs: [{ sd_hash: SD, state: "running", have: 3, total: 10 }] });
    await renderIt(api);
    const button = screen.getByText("Keeping... 3/10") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("shows it is kept, and stops keeping it when clicked", async () => {
    const api = makeApi({ pinned: [SD], jobs: [{ sd_hash: SD, state: "done", have: 5, total: 5 }] });
    await renderIt(api);
    fireEvent.click(screen.getByText("Kept available"));
    await waitFor(() => expect(api.unpin).toHaveBeenCalledWith(SD));
  });

  it("offers to try again, with the reason, when the pin failed", async () => {
    const api = makeApi({
      pinned: [SD],
      jobs: [{ sd_hash: SD, state: "failed", error: "2 of 5 blobs could not be found on any peer" }],
    });
    await renderIt(api);
    const button = screen.getByText("Try again to keep") as HTMLButtonElement;
    expect(button.title).toMatch(/could not be found/);
    fireEvent.click(button);
    await waitFor(() => expect(api.pin).toHaveBeenCalledWith(SD));
  });

  it("shows the error when pinning is refused, such as no room", async () => {
    const api = makeApi(
      {},
      {
        pin: jest
          .fn()
          .mockRejectedValue(new Error("not enough room: pinned content would be more than the disk limit")),
      }
    );
    await renderIt(api);
    fireEvent.click(screen.getByText("Keep available"));
    await waitFor(() =>
      expect((screen.getByText("Try again to keep") as HTMLButtonElement).title).toMatch(/not enough room/)
    );
  });

  it("shows nothing when the seeder does not answer", async () => {
    const api = makeApi({}, { getSettings: jest.fn().mockRejectedValue(new Error("down")) });
    const view = await renderIt(api);
    expect(view.container.textContent).toBe("");
  });
});
