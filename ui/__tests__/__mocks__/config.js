// Test double for the root config.js (which reads .env files at import time).
module.exports = {
  COMMENT_SERVER_API: 'https://comments.default.example/api/v2',
  // As in .env.defaults: the search reducer reads it at import time.
  LIGHTHOUSE_DEFAULT_TYPES: 'audio,video,text,image,application',
};
