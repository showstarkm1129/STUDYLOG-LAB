// Throwaway UI preview. Serves only the prototype, without accessing the portal or user files.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const html = path.join(__dirname, "bulk-download-theme-prototype.html");
http.createServer((request, response) => {
  if (new URL(request.url, "http://localhost").pathname !== "/") {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  fs.createReadStream(html).pipe(response);
}).listen(4177, "127.0.0.1", () => console.log("Theme preview: http://127.0.0.1:4177/?variant=A"));
