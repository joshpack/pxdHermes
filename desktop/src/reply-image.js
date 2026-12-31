function mediaScope(cfg) {
  const { projectScope } = require('./api');
  return JSON.stringify([projectScope(cfg), cfg.sshHost, cfg.sshUser, cfg.sshPort, cfg.sshKey]);
}
// Only a single validated leaf ever enters the fixed SSH command.
async function replyImage(cfg, name, run, scope) {
  if (scope !== mediaScope(cfg)) throw Error('Image connection changed');
  if (typeof name !== 'string' || !/^[a-zA-Z0-9][\w.-]{0,150}\.(png|jpe?g|gif|webp|bmp)$/i.test(name)
      || !cfg.sshHost || /^-/.test(cfg.sshUser || '')) throw Error('Invalid shared image');
  const url = (await run(cfg, `~/.local/bin/pxd-reply-image ${name}`, null, 12000)).trim();
  if (url.length > 7000000 || !/^data:image\/(png|jpeg|gif|webp|bmp);base64,[A-Za-z0-9+/]+=*$/.test(url))
    throw Error('Image unavailable');
  return url;
}
module.exports = { replyImage, mediaScope };
