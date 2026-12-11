const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { before, after, test } = require("node:test");
const express = require("express");
const { S3Client } = require("@aws-sdk/client-s3");

// Exercise real signing with fake credentials, without contacting R2.
process.env.R2_ENDPOINT = "https://preview-test.r2.cloudflarestorage.com";
process.env.R2_BUCKET_NAME = "test-bucket";
process.env.AWS_ACCESS_KEY_ID = "test-access-key";
process.env.AWS_SECRET_ACCESS_KEY = "test-secret-key";
const originalListen = express.application.listen;
express.application.listen = () => {};
const app = require("../index");
express.application.listen = originalListen;

let server;
let baseUrl;
before(async () => {
    server = http.createServer(app).listen(0, "127.0.0.1");
    await once(server, "listening");
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise(resolve => server.close(resolve)));

function preview(query) {
    return fetch(`${baseUrl}/preview-file?${new URLSearchParams(query)}`, { redirect: "manual" });
}

test("signs exactly one image key with inline disposition and a browser image type", async (t) => {
    const send = t.mock.method(S3Client.prototype, "send", () => assert.fail("Preview must not list or fetch objects"));
    const keys = ["root.PNG", "dự án/ảnh #1+&?%.webp", "photos/./original.JPG", "icons/icon.svg"];
    for (const key of keys) {
        const response = await preview({ key });
        assert.equal(response.status, 302);
        assert.equal(response.headers.get("cache-control"), "no-store");
        const url = new URL(response.headers.get("location"));
        assert.equal(url.origin, "https://test-bucket.preview-test.r2.cloudflarestorage.com");
        // URL parsing normalizes /./; check the raw signed path for exact key preservation.
        const rawPath = response.headers.get("location").split("?")[0].split(".com")[1];
        assert.equal(decodeURIComponent(rawPath), `/${key}`);
        assert.equal(url.searchParams.get("response-content-disposition"), "inline");
        assert.match(url.searchParams.get("response-content-type"), /^image\//);
        assert.equal(url.searchParams.get("X-Amz-Expires"), "300");
        assert.ok(url.searchParams.get("X-Amz-Signature"));
    }
    assert.equal(send.mock.callCount(), 0);
});

test("supports all advertised formats with matching content types", async () => {
    const formats = {
        jpg: "image/jpeg", jpeg: "image/jpeg", jfif: "image/jpeg", png: "image/png",
        gif: "image/gif", webp: "image/webp", avif: "image/avif", svg: "image/svg+xml",
        bmp: "image/bmp", ico: "image/x-icon"
    };
    for (const [extension, contentType] of Object.entries(formats)) {
        const response = await preview({ key: `image.${extension}` });
        assert.equal(response.status, 302);
        assert.equal(new URL(response.headers.get("location")).searchParams.get("response-content-type"), contentType);
    }
});

test("rejects missing, structured, oversized, and unsupported keys", async () => {
    for (const query of [{}, { key: "" }, { "key[]": "image.png" }, { key: "photos/" }, { key: `${"ả".repeat(400)}.jpg` }]) {
        const response = await preview(query);
        assert.equal(response.status, 400);
        assert.equal(response.headers.get("location"), null);
    }
    for (const key of ["index.html", "image.png.html", "image", "image.heic", "image.tiff"]) {
        const response = await preview({ key });
        assert.equal(response.status, 415);
        assert.equal(response.headers.get("location"), null);
    }
});
