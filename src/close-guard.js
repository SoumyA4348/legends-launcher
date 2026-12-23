// Closing the launcher ends the game it started, so the player is asked first while one is running.
function guardClose(window, { isGameRunning, ask }) {
  let asking = false;
  let confirmed = false;
  window.on("close", async (event) => {
    if (confirmed || !isGameRunning()) return;
    event.preventDefault();
    if (asking) return;
    asking = true;
    // If the question can't be shown, close: a launcher that refuses to close is worse.
    confirmed = await ask().catch(() => true);
    asking = false;
    if (confirmed) window.close();
  });
}

module.exports = { guardClose };
