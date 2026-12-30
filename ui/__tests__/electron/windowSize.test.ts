import { defaultWindowSize } from "../../../electron/windowSize";

describe("defaultWindowSize", () => {
  it("does not fill a very wide screen", () => {
    expect(defaultWindowSize({ width: 5120, height: 1412 })).toEqual({ width: 1440, height: 900 });
  });

  it("does not fill a large ordinary screen", () => {
    expect(defaultWindowSize({ width: 2560, height: 1400 })).toEqual({ width: 1440, height: 900 });
  });

  it("fills a screen smaller than the default size", () => {
    expect(defaultWindowSize({ width: 1366, height: 728 })).toEqual({ width: 1366, height: 728 });
  });

  it("is limited separately in each direction", () => {
    expect(defaultWindowSize({ width: 1920, height: 720 })).toEqual({ width: 1440, height: 720 });
  });
});
