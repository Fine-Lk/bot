// Encrypted Firebase web config for project "botfire-a4710".
// Decrypted synchronously at runtime so no plaintext SDK keys appear in git.
(function () {
  var _p = "H1UOfyIUJiEOBBQ2GiI8Eym1nqzysfq9uKmU8v/kwrTwxto/LBpTVlFkZkVIHREJZ10gOzeFm5mJ9a6opLe4lpLbi72voLP/BEpfXX5wenQ/RFpDFmN7f3JlgcHfxcK2t7u41M2XwdX4wPu8UkkZVAstNiY1H0NXUF1hfnApaJnPlZKsqZ6mtM3dipq0vuvw+wdPUkw/cDdxaRhJRFlEZmNxYYSOyZqDsK2/5sWVjcTD8Kvk7hhLGhQbIRUwPzhXEn9QNDU7PC+ZjZSYp7bv5+PbmpaS5Pv61ftVHVFGUXlwd21YS1BWW30qJSvbnoXFyamt7uqHj5TYmb2x5/63BVtEHGlrYX4/FElfXn55dHBkzIeJpKLs5vLW3MnVpsCg3aeaPFVbDw==";
  var _k = "ict-botfire-2026-sdk-shield";
  var bin = typeof atob === "function"
    ? atob(_p)
    : Buffer.from(_p, "base64").toString("binary");
  var out = [];
  for (var i = 0; i < bin.length; i++) {
    var b = bin.charCodeAt(i) ^ _k.charCodeAt(i % _k.length) ^ ((i * 7 + 13) & 0xff);
    out.push(String.fromCharCode(b & 0xff));
  }
  var root = typeof window !== "undefined" ? window : globalThis;
  root.FIREBASE_CONFIG = JSON.parse(out.join(""));
})();
