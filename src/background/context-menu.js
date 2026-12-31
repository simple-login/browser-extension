import { handleNewRandomAlias } from "./create-alias";
import browser from "webextension-polyfill";

function displayAndCopy(alias, error) {
  function showSLDialog(message) {
    const dialog = document.createElement("div");

    Object.assign(dialog.style, {
      position: "fixed",
      bottom: "0",
      right: "0",
      margin: "0.7em",
      padding: "0.7em",
      fontFamily: "Verdana, Arial, Helvetica, sans-serif",
      fontSize: "1em",
      pointerEvents: "none",
      zIndex: "999999",
      background: "white",
      border: "2px solid #777",
      borderRadius: "5px",
    });

    dialog.innerText = message;
    document.body.appendChild(dialog);

    setTimeout(() => dialog.remove(), 3000);
  }

  function fallbackCopy(text) {
    const textarea = document.createElement("textarea");

    textarea.value = text;

    Object.assign(textarea.style, {
      position: "fixed",
      top: "0",
      left: "0",
      opacity: "0",
      pointerEvents: "none",
    });

    document.body.appendChild(textarea);

    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);

    let copied = false;

    try {
      copied = document.execCommand("copy");
    } catch (error) {
      console.error("SimpleLogin: fallback copy failed", error);
    } finally {
      textarea.remove();
    }

    return copied;
  }

  async function copyText(text) {
    if (!text) {
      showSLDialog(`ERROR: ${error || "Empty alias"}`);
      return;
    }

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        showSLDialog(`${text} copied to clipboard`);
        return;
      }
    } catch (error) {
      console.warn("SimpleLogin: Clipboard API failed", error);
    }

    const copied = fallbackCopy(text);

    if (copied) {
      showSLDialog(`${text} copied to clipboard`);
    } else {
      showSLDialog("ERROR: Unable to copy alias");
      console.error("SimpleLogin: all clipboard methods failed");
    }
  }

  void copyText(alias);
}

function generateAliasHandlerJS(tab, res) {
  chrome.scripting
    .executeScript({
      target: { tabId: tab.id },
      func: displayAndCopy,
      args: [res.alias || null, res.error || null],
    })
    .then(() => console.log("injected a function"));
}

async function handleOnClickContextMenu(info, tab) {
  const res = await handleNewRandomAlias(info.pageUrl);
  generateAliasHandlerJS(tab, res);
}

export { handleOnClickContextMenu, generateAliasHandlerJS };
