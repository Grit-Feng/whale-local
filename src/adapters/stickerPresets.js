'use strict';

// Retired compatibility entry point: never read or copy bundled images.
async function installPresets() {
  throw Object.assign(new Error('内置表情包已移除，请上传自己的图片。'), { statusCode: 410 });
}
module.exports = { installPresets };
