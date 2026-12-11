import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const require = createRequire(import.meta.url);
function load(path, dependencies = {}) {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022
  } });
  const module = { exports: {} };
  new Function("require", "module", "exports", outputText)(
    (name) => dependencies[name] ?? require(name), module, module.exports
  );
  return module.exports;
}

const reference = load("../src/lib/video-reference.ts");
const coverImage = load("../src/lib/cover-image.ts");
const youtube = load("../src/lib/youtube.ts");
const filePreview = load("../src/lib/file-preview.ts");
const { getFilePreviewUrl } = filePreview;
const coverUrl = "https://api.example.invalid/covers/12345678-abcd-4321-8888-123456789abc.webp";
const { VideoPoster } = load("../src/components/VideoPoster.tsx", {
  "next/image": { default: ({ src, alt }) => createElement("img", { src, alt }) }
});
const { CoverField } = load("../src/components/CoverField.tsx", {
  "next/image": { default: () => null },
  "@/lib/cover-image": coverImage,
  "@/lib/video-client": {},
});
const { VideoSourceField } = load("../src/components/VideoSourceField.tsx", {
  "@/lib/video-reference": reference,
  "@/components/VideoUpload": { VideoUpload: () => createElement("input", { type: "file" }) }
});

test("handouts retain their Drive access key and use the embeddable preview URL", () => {
  assert.equal(getFilePreviewUrl("https://drive.google.com/file/d/example_1/view?usp=sharing&resourcekey=example-key"),
    "https://drive.google.com/file/d/example_1/preview?resourcekey=example-key");
  assert.equal(getFilePreviewUrl("https://docs.google.com/document/d/example_2/edit"),
    "https://docs.google.com/document/d/example_2/preview");
  assert.equal(getFilePreviewUrl("https://example.invalid/handout.PDF"), "https://example.invalid/handout.PDF");
  assert.equal(getFilePreviewUrl("javascript:alert(1)"), undefined);
});

test("only the active source is rendered; file upload is gated by the pilot flag", () => {
  const prior = process.env.NEXT_PUBLIC_VIDEO_PILOT;
  const render = (source, uploading = false) => renderToStaticMarkup(createElement(VideoSourceField, {
    source, uploading, value: "", error: "", onSourceChange() {}, onChange() {}, onBusy() {}
  }));
  try {
    process.env.NEXT_PUBLIC_VIDEO_PILOT = "1";
    const link = render("link");
    assert.match(link, /<select/);
    assert.match(link, /Загрузить файл/);
    assert.match(link, /type="url"/);
    assert.doesNotMatch(link, /type="file"/);
    const file = render("file", true);
    assert.match(file, /<select[^>]*disabled/);
    assert.match(file, /type="file"/);
    assert.doesNotMatch(file, /type="url"/);
    delete process.env.NEXT_PUBLIC_VIDEO_PILOT;
    assert.doesNotMatch(render("link"), /<select|Загрузить файл/);
  } finally {
    if (prior === undefined) delete process.env.NEXT_PUBLIC_VIDEO_PILOT;
    else process.env.NEXT_PUBLIC_VIDEO_PILOT = prior;
  }
});

test("cover field retains existing URL and provides file selection", () => {
  const markup = renderToStaticMarkup(createElement(CoverField, {
    label: "Обложка", value: "https://example.invalid/existing.jpg", onChange() {}, onBusy() {}
  }));
  assert.match(markup, /value="https:\/\/example\.invalid\/existing\.jpg"/);
  assert.match(markup, /Загрузить обложку/);
  assert.match(markup, /type="file"/);
  assert.match(markup, /accept="[^"]*image\/webp/);
});

test("an empty or mismatched source cannot be saved as the newly chosen source", () => {
  const file = "hetzner:lessons/12345678-abcd-4321-8888-123456789abc.mp4";
  const link = "https://www.youtube.com/watch?v=example";
  assert.equal(reference.videoSourceOf(file), "file");
  assert.equal(reference.videoSourceOf(link), "link");
  assert.equal(reference.validVideoSource("file", file), true);
  assert.equal(reference.validVideoSource("link", link), true);
  assert.equal(reference.validVideoSource("file", link), false);
  assert.equal(reference.validVideoSource("link", file), false);
  assert.equal(reference.validVideoSource("file", ""), false);
  assert.equal(reference.validVideoSource("link", ""), false);
  assert.equal(reference.validVideoSource("link", "javascript:void(0)"), false);
});

test("direct MP4 upload accepts large files up to the Hetzner single-request limit", () => {
  assert.equal(reference.isValidVideoSize(1024 ** 3 + 1), true);
  assert.equal(reference.isValidVideoSize(5_000_000_000), true);
  assert.equal(reference.isValidVideoSize(5_000_000_001), false);
  assert.equal(reference.isValidVideoSize(0), false);
  assert.equal(reference.isValidVideoSize(1.5), false);
  assert.equal(reference.isValidVideoSize("5000000000"), false);
});

function loadReadyPrivatePlayer() {
  const state = ["https://video.example.test/signed.mp4", "", 0];
  return load("../src/components/PrivateVideoPlayer.tsx", {
    react: {
      useEffect() {}, useRef: (current) => ({ current }),
      useState: () => [state.shift(), () => {}],
    },
    "@/lib/video-client": {},
    "@/components/AdaptiveVideo": {},
  }).PrivateVideoPlayer;
}

test("private player keeps playback controls but hides the download command", () => {
  const video = loadReadyPrivatePlayer()({ id: "lesson", title: "Lesson" });
  const markup = renderToStaticMarkup(video);
  assert.match(markup, /<video[^>]+\bcontrols=""/);
  assert.match(markup, /\bcontrolsList="nodownload"/i);
  let prevented = false;
  video.props.onContextMenu({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
});

test("private video accepts the same cover as its native poster after Play", () => {
  const video = loadReadyPrivatePlayer()({ id: "lesson", title: "Lesson", poster: coverUrl, autoPlay: true });
  assert.equal(video.props.poster, coverUrl);
  assert.equal(video.props.autoPlay, true);
});

test("legacy lessons keep their embedded player alongside private video lessons", () => {
  const { ContentModal } = load("../src/components/ContentModal.tsx", {
    "@/components/ShareLinkButton": load("../src/components/ShareLinkButton.tsx", {
      "@/lib/content-link": load("../src/lib/content-link.ts")
    }),
    "@/lib/video-reference": reference,
    "@/lib/youtube": youtube,
    "@/lib/cover-image": coverImage,
    "@/lib/file-preview": filePreview,
    "@/components/VideoPoster": { VideoPoster },
    "@/components/PrivateVideoPlayer": { PrivateVideoPlayer: () => createElement("video", { controls: true }) },
  });
  const render = (url, coverUrl) => renderToStaticMarkup(createElement(ContentModal, {
    material: { id: "lesson", type: "video", title: "Lesson", format: "Video", description: "Test", category: [], tags: [], url, coverUrl },
    onClose() {},
  }));
  const legacy = render("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  assert.match(legacy, /<iframe[^>]+src="https:\/\/www\.youtube(?:-nocookie)?\.com\/embed\/dQw4w9WgXcQ/);
  assert.match(legacy, /Открыть источник/);
  const privateVideo = render("hetzner:lessons/12345678-abcd-4321-8888-123456789abc.mp4");
  assert.match(privateVideo, /<video/);
  assert.doesNotMatch(privateVideo, /<iframe|Открыть источник|hetzner:/);
  for (const source of ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "hetzner:lessons/12345678-abcd-4321-8888-123456789abc.mp4"]) {
    const covered = render(source, coverUrl);
    assert.ok(covered.includes(coverUrl));
    assert.match(covered, /aria-label="Воспроизвести: Lesson"/);
    assert.doesNotMatch(covered, /<iframe|<video/);
  }
});

test("autoplay is only added to supported HTTPS video embeds", () => {
  assert.equal(youtube.withEmbedAutoplay("https://www.youtube.com/embed/abcdef?start=40"),
    "https://www.youtube.com/embed/abcdef?start=40&autoplay=1");
  assert.equal(youtube.withEmbedAutoplay("https://player.vimeo.com/video/456?h=abc"),
    "https://player.vimeo.com/video/456?h=abc&autoplay=1");
  assert.equal(youtube.withEmbedAutoplay("https://drive.google.com/file/d/abc/preview"),
    "https://drive.google.com/file/d/abc/preview");
  assert.equal(coverImage.coverImageSrc("javascript:void(0)"), undefined);
  assert.equal(coverImage.coverImageSrc(coverUrl), coverUrl);
});
