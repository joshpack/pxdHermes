'use strict';

function installContextMenu(win, Menu) {
  win.webContents.on('context-menu', (_event, { isEditable, selectionText, editFlags }) => {
    const canCopy = Boolean(editFlags.canCopy);
    const items = [];
    if (isEditable || (selectionText && canCopy)) items.push({ role: 'copy', enabled: canCopy });
    if (isEditable) items.push({ role: 'paste', enabled: Boolean(editFlags.canPaste) });
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });
}

module.exports = { installContextMenu };
