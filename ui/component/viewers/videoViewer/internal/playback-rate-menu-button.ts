//@ts-nocheck
import videojs from "video.js";

const NAME = "PlaybackRateMenuButton";
const MenuButton = videojs.getComponent("MenuButton");
const VideoJsPlaybackRateMenuButton = videojs.getComponent(NAME);

/**
 * Opens the playback rate menu on click only. The stock button opens it on
 * hover, which gets in the way of the seek bar above it, and steps through the
 * rates on click (#371).
 */
class PlaybackRateMenuButton extends VideoJsPlaybackRateMenuButton {
  constructor(player: unknown, options: unknown) {
    super(player, options);
    this.menuButton_.off("mouseenter");

    // The menu closes itself when focus leaves it, unless focus went to the
    // button, which it expects to be the first child. The stock button puts its
    // label there, so a click to close the menu would close and reopen it.
    this.el().insertBefore(this.menuButton_.el(), this.el().firstChild);
  }

  handleClick(event: unknown) {
    // Open or close the menu, instead of selecting the next rate.
    MenuButton.prototype.handleClick.call(this, event);
  }
}

videojs.registerComponent(NAME, PlaybackRateMenuButton);

export default PlaybackRateMenuButton;
