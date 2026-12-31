/**
 * @jest-environment jsdom
 */
// The playback rate menu opens on click, not on hover (#371).
import videojs from "video.js";
import "component/viewers/videoViewer/internal/playback-rate-menu-button";

let player: any;
let rateButton: any;
let button: HTMLElement;

beforeEach(() => {
  jest.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  document.body.innerHTML = `<video class="video-js"></video>`;
  player = videojs(document.querySelector("video")!, { controls: true, playbackRates: [1, 2, 3] });
  rateButton = player.getChild("ControlBar").getChild("PlaybackRateMenuButton");
  button = rateButton.el().querySelector("button");
});

afterEach(() => {
  player.dispose();
  jest.restoreAllMocks();
});

const isOpen = () => rateButton.menu.hasClass("vjs-lock-showing") || rateButton.hasClass("vjs-hover");

it("stays closed on hover", () => {
  button.dispatchEvent(new MouseEvent("mouseenter"));
  expect(isOpen()).toBe(false);
});

it("opens on click without changing the rate, and closes on a second click", () => {
  const setRate = jest.spyOn(player, "playbackRate");
  button.focus();
  button.click();
  expect(isOpen()).toBe(true);
  button.focus(); // A real click moves focus out of the menu to the button first.
  button.click();
  expect(isOpen()).toBe(false);
  expect(setRate).not.toHaveBeenCalledWith(expect.any(Number));
});

it("sets the chosen rate and closes", () => {
  const setRate = jest.spyOn(player, "playbackRate");
  button.click();
  const item: any = Array.from(rateButton.el().querySelectorAll("li")).find((li: any) => /^3x/.test(li.textContent));
  item.click();
  expect(setRate).toHaveBeenCalledWith(3);
  expect(isOpen()).toBe(false);
});
