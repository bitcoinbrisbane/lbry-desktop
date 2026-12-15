/**
 * @jest-environment jsdom
 */
// TEMPORARY: goes with electron/seeder, see bitcoinbrisbane/lbry-desktop#814.
import * as React from "react";
import { render, screen, act } from "@testing-library/react";
import useSeederAvailable, { SEEDER_SETTINGS_CHANGED } from "../../effects/use-seeder-available";

function Probe({ api }: { api: any }) {
  const available = useSeederAvailable(api);
  return <span data-testid="state">{available ? "shown" : "hidden"}</span>;
}

const settings = (extra: any = {}) => ({
  enabled: false,
  maxBytes: 1,
  running: true,
  disabled: false,
  forcedOff: false,
  ...extra,
});

async function show(getSettings: jest.Mock) {
  const view = render(<Probe api={{ getSettings }} />);
  await act(async () => {});
  return view;
}

describe("useSeederAvailable", () => {
  it("is hidden until it is known, then shown for a seeder that is on", async () => {
    let resolve: (value: any) => void = () => {};
    const getSettings = jest.fn(() => new Promise((r) => (resolve = r)));
    render(<Probe api={{ getSettings }} />);
    expect(screen.getByTestId("state").textContent).toBe("hidden");
    await act(async () => resolve(settings()));
    expect(screen.getByTestId("state").textContent).toBe("shown");
  });

  it("stays shown for a seeder that is only not running: its pages say why", async () => {
    await show(jest.fn().mockResolvedValue(settings({ running: false })));
    expect(screen.getByTestId("state").textContent).toBe("shown");
  });

  it("is hidden when the seeder is turned off, by the setting or by LBRY_NO_SEEDER", async () => {
    const turnedOff = await show(jest.fn().mockResolvedValue(settings({ disabled: true })));
    expect(screen.getByTestId("state").textContent).toBe("hidden");
    turnedOff.unmount();
    await show(jest.fn().mockResolvedValue(settings({ forcedOff: true })));
    expect(screen.getByTestId("state").textContent).toBe("hidden");
  });

  it("is hidden when the main process does not answer, or there is none to ask", async () => {
    await show(jest.fn().mockRejectedValue(new Error("down")));
    expect(screen.getByTestId("state").textContent).toBe("hidden");
    const none = jest.fn(() => {
      throw new TypeError("ipc.invoke is not a function");
    });
    await show(none as any);
    expect(screen.getAllByTestId("state").every((el) => el.textContent === "hidden")).toBe(true);
  });

  it("looks again when the settings change", async () => {
    const getSettings = jest.fn().mockResolvedValue(settings());
    await show(getSettings);
    expect(screen.getByTestId("state").textContent).toBe("shown");
    getSettings.mockResolvedValue(settings({ disabled: true }));
    await act(async () => {
      window.dispatchEvent(new Event(SEEDER_SETTINGS_CHANGED));
    });
    expect(screen.getByTestId("state").textContent).toBe("hidden");
  });

  it("stops listening when it goes away", async () => {
    const getSettings = jest.fn().mockResolvedValue(settings());
    const view = await show(getSettings);
    view.unmount();
    const before = getSettings.mock.calls.length;
    window.dispatchEvent(new Event(SEEDER_SETTINGS_CHANGED));
    expect(getSettings.mock.calls.length).toBe(before);
  });
});
