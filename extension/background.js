// Toolbar icon or shortcut arms the tracer in every frame of the active tab.
async function arm(tab) {
  if (!tab || tab.id === undefined) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      world: 'MAIN',
      func: () => window.__endpointTracer && window.__endpointTracer.arm(),
    });
  } catch (error) {
    console.warn('[endpoint-tracer] cannot run on this page:', error.message);
  }
}

chrome.action.onClicked.addListener(arm);
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'arm-tracer') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  arm(tab);
});
