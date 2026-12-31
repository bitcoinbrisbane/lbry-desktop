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
      MockReact.createElement("button", { onClick: props.onClick, disabled: props.disabled }, props.label),
  };
});
jest.mock("component/common/card", () => ({
  __esModule: true,
  default: (props: any) => props.body,
}));
jest.mock("component/settingsRow", () => {
  const MockReact = require("react");
  return {
    __esModule: true,
    default: (props: any) =>
      MockReact.createElement("div", null, props.title, props.subtitle, props.children, props.footer),
  };
});
jest.mock("component/common/form", () => {
  const MockReact = require("react");
  return {
    __esModule: true,
    FormField: (props: any) =>
      props.type === "checkbox"
        ? MockReact.createElement("input", {
            "data-testid": props.name,
            type: "checkbox",
            checked: props.checked,
            disabled: props.disabled,
            onChange: props.onChange,
          })
        : MockReact.createElement(
            "span",
            null,
            MockReact.createElement("input", {
              "data-testid": props.name,
              type: props.type,
              value: props.value,
              disabled: props.disabled,
              onChange: props.onChange,
            }),
            props.inputButton
          ),
  };
});

import SettingSeeder from "../../component/settingSeeder/view";

const GIB = 1024 * 1024 * 1024;
const status = (extra: any = {}) => ({
  blobs: 12,
  size_bytes: 3 * GIB,
  limit_bytes: 5 * GIB,
  serving: { listening: true },
  dht: { listening: true, connected: true, nodes: 40 },
  ...extra,
});

function makeApi(given: any, overrides: any = {}): any {
  const settings = { disabled: false, forcedOff: false, engine: "builtin", ...given };
  return {
    getSettings: jest.fn().mockResolvedValue(settings),
    status: jest.fn().mockResolvedValue(status()),
    setSettings: jest.fn(async (patch: any) => ({ ...settings, ...patch })),
    pinned: jest.fn().mockResolvedValue([]),
    unpin: jest.fn().mockResolvedValue("Unpinned"),
    ...overrides,
  };
}

async function renderIt(api: any) {
  const view = render(<SettingSeeder api={api} refreshMs={100000} />);
  await act(async () => {});
  return view;
}

describe("SettingSeeder", () => {
  it("shows what it holds and that it is not sharing while off", async () => {
    await renderIt(makeApi({ enabled: false, maxBytes: 5 * GIB, running: true }));
    expect(screen.getByText(/12 blobs held, 3\.00 GB of 5\.00 GB used\. Not sharing with others\./)).toBeTruthy();
    expect((screen.getByTestId("seeder_enabled") as HTMLInputElement).checked).toBe(false);
    expect((screen.getByTestId("seeder_max_gb") as HTMLInputElement).value).toBe("5");
  });

  it("says which ports it opens before the person turns it on", async () => {
    await renderIt(makeApi({ enabled: false, maxBytes: 5 * GIB, running: true }));
    expect(screen.getByText(/TCP port 3334 and UDP port 4445/)).toBeTruthy();
  });

  it("turns seeding on", async () => {
    const api = makeApi({ enabled: false, maxBytes: 5 * GIB, running: true });
    await renderIt(api);
    fireEvent.click(screen.getByTestId("seeder_enabled"));
    await waitFor(() => expect(api.setSettings).toHaveBeenCalledWith({ enabled: true }));
  });

  it("lets the person choose LBRY Oxide, and says what choosing it does", async () => {
    const api = makeApi({ enabled: false, maxBytes: 5 * GIB, running: true, engine: "builtin" });
    await renderIt(api);
    expect(screen.getByText(/downloads version 0\.8\.2/)).toBeTruthy();
    fireEvent.change(screen.getByTestId("seeder_engine"), { target: { value: "oxide" } });
    await waitFor(() => expect(api.setSettings).toHaveBeenCalledWith({ engine: "oxide" }));
  });

  it("says how LBRY Oxide is sharing, and that a bridge sees what you hold", async () => {
    const api = makeApi(
      { enabled: true, maxBytes: 5 * GIB, running: true, engine: "oxide" },
      { status: jest.fn().mockResolvedValue(status({ oxide: { role: "seed", giving: "bridge", reach: "no" } })) }
    );
    await renderIt(api);
    expect(screen.getByText(/Sharing through a bridge, so no port needs to be open/)).toBeTruthy();
    expect(screen.getByText(/who then sees your address and which content you hold/)).toBeTruthy();
  });

  it("shows the download, or why LBRY Oxide did not start", async () => {
    await renderIt(
      makeApi({ enabled: true, maxBytes: 5 * GIB, running: false, engine: "oxide", note: "Getting LBRY Oxide..." })
    );
    expect(screen.getByText("Getting LBRY Oxide...")).toBeTruthy();
  });

  it("names the same LBRY Oxide version the main process downloads", () => {
    const view = require("fs").readFileSync(
      require("path").join(__dirname, "../../component/settingSeeder/view.tsx"),
      "utf8"
    );
    const { OXIDE_VERSION } = require("../../../electron/seeder/oxideRelease");
    expect(view).toContain(`const OXIDE_VERSION = "${OXIDE_VERSION}";`);
  });

  it("shows the network once it is on and joined", async () => {
    await renderIt(makeApi({ enabled: true, maxBytes: 5 * GIB, running: true }));
    expect(screen.getByText(/Sharing\. Found 40 nodes on the network\./)).toBeTruthy();
  });

  it("says it is still joining before the DHT answers", async () => {
    const api = makeApi(
      { enabled: true, maxBytes: 5 * GIB, running: true },
      { status: jest.fn().mockResolvedValue(status({ dht: { listening: true, connected: false } })) }
    );
    await renderIt(api);
    expect(screen.getByText(/Sharing, still joining the network\./)).toBeTruthy();
  });

  it("saves a new limit in bytes, and only when it is valid", async () => {
    const api = makeApi({ enabled: false, maxBytes: 5 * GIB, running: true });
    await renderIt(api);
    const save = screen.getByText("Save") as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.change(screen.getByTestId("seeder_max_gb"), { target: { value: "0.01" } });
    expect((screen.getByText("Save") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Enter a limit between/)).toBeTruthy();

    fireEvent.change(screen.getByTestId("seeder_max_gb"), { target: { value: "20" } });
    expect((screen.getByText("Save") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByText("Save"));
    await waitFor(() => expect(api.setSettings).toHaveBeenCalledWith({ maxBytes: 20 * GIB }));
  });

  it("shows the error when the settings cannot be saved", async () => {
    const api = makeApi(
      { enabled: false, maxBytes: 5 * GIB, running: true },
      { setSettings: jest.fn().mockRejectedValue(new Error("The disk limit must be between 100 MiB and 10 TiB")) }
    );
    await renderIt(api);
    fireEvent.click(screen.getByTestId("seeder_enabled"));
    await waitFor(() => expect(screen.getByText(/The disk limit must be between/)).toBeTruthy());
  });

  it("says so when the seeder is not running, and does not ask it for a status", async () => {
    const api = makeApi({ enabled: false, maxBytes: 5 * GIB, running: false });
    await renderIt(api);
    expect(screen.getByText("The seeder is not running.")).toBeTruthy();
    expect(api.status).not.toHaveBeenCalled();
  });

  it("lists what is kept, and stops keeping it", async () => {
    const api = makeApi(
      { enabled: true, maxBytes: 5 * GIB, running: true },
      {
        pinned: jest.fn().mockResolvedValue([{ sd_hash: "ab".repeat(48), blobs: 4, bytes: 3 * 1024 * 1024 }]),
      }
    );
    await renderIt(api);
    expect(screen.getByText(/abababababab \(4 blobs, 3\.0 MB\)/)).toBeTruthy();
    fireEvent.click(screen.getByText("Stop keeping"));
    await waitFor(() => expect(api.unpin).toHaveBeenCalledWith("ab".repeat(48)));
  });

  it("says nothing is kept yet", async () => {
    await renderIt(makeApi({ enabled: true, maxBytes: 5 * GIB, running: true }));
    expect(screen.getByText("Nothing yet.")).toBeTruthy();
  });

  const withReach = (tcp: string, udp: string) =>
    makeApi(
      { enabled: true, maxBytes: 5 * GIB, running: true },
      { status: jest.fn().mockResolvedValue(status({ reachability: { tcp: { state: tcp }, udp: { state: udp } } })) }
    );

  it("says it is reachable when both ports have been reached from outside", async () => {
    await renderIt(withReach("reachable", "reachable"));
    expect(screen.getByText(/Reachable from outside: other people can find you/)).toBeTruthy();
  });

  it("says nobody has reached it yet, and what to do, rather than that it is closed", async () => {
    await renderIt(withReach("unknown", "unknown"));
    expect(screen.getByText(/Nobody from outside has reached you yet.*forward TCP 3334 and UDP 4445/)).toBeTruthy();
    expect(screen.queryByText(/closed|blocked/i)).toBeNull();
  });

  it("tells apart a reachable DHT port from a reachable download port", async () => {
    const udpOnly = await renderIt(withReach("unknown", "reachable"));
    expect(screen.getByText(/nobody has reached TCP 3334 to download yet/)).toBeTruthy();
    udpOnly.unmount();
    await renderIt(withReach("reachable", "unknown"));
    expect(screen.getByText(/nobody has reached UDP 4445 yet/)).toBeTruthy();
  });

  it("says nothing about reachability while seeding is off", async () => {
    await renderIt(
      makeApi(
        { enabled: false, maxBytes: 5 * GIB, running: true },
        {
          status: jest
            .fn()
            .mockResolvedValue(status({ reachability: { tcp: { state: "off" }, udp: { state: "off" } } })),
        }
      )
    );
    expect(screen.queryByText(/reached you|Reachable from outside|reached TCP|reached UDP/)).toBeNull();
  });

  it("offers to turn the seeder off completely, and saves it", async () => {
    const api = makeApi({ enabled: true, maxBytes: 5 * GIB, disabled: false, forcedOff: false, running: true });
    await renderIt(api);
    const toggle = screen.getByTestId("seeder_disabled") as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);
    await waitFor(() => expect(api.setSettings).toHaveBeenCalledWith({ disabled: true }));
  });

  it("tells the rest of the app when the setting changes", async () => {
    const heard = jest.fn();
    window.addEventListener("seeder-settings-changed", heard);
    const api = makeApi({ enabled: true, maxBytes: 5 * GIB, disabled: false, forcedOff: false, running: true });
    await renderIt(api);
    fireEvent.click(screen.getByTestId("seeder_disabled"));
    await waitFor(() => expect(heard).toHaveBeenCalled());
    window.removeEventListener("seeder-settings-changed", heard);
  });

  it("shows only the way back while it is turned off", async () => {
    await renderIt(makeApi({ enabled: true, maxBytes: 5 * GIB, disabled: true, forcedOff: false, running: false }));
    expect((screen.getByTestId("seeder_disabled") as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByTestId("seeder_enabled")).toBeNull();
    expect(screen.queryByTestId("seeder_max_gb")).toBeNull();
    expect(screen.queryByText("Nothing yet.")).toBeNull();
  });

  it("says when it is turned off by LBRY_NO_SEEDER, and cannot be changed", async () => {
    await renderIt(makeApi({ enabled: false, maxBytes: 5 * GIB, disabled: false, forcedOff: true, running: false }));
    expect(screen.getByText(/LBRY_NO_SEEDER/)).toBeTruthy();
    const toggle = screen.getByTestId("seeder_disabled") as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    expect(toggle.disabled).toBe(true);
    expect(screen.queryByTestId("seeder_enabled")).toBeNull();
  });
});
