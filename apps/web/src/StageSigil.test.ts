import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CastAgent } from "./cast.ts";
import { StageSigil } from "./StageSigil.tsx";

const ellie: CastAgent = { id: "capella", displayName: "Capella", shortName: "Ellie", accent: "#8a3a4a" };

describe("the stage without a 2D model", () => {
  it("shows her initial and tells the owner how to build the model", () => {
    const html = renderToStaticMarkup(createElement(StageSigil, { agent: ellie, note: "missing" }));
    expect(html).toContain('class="sigil-letter"');
    expect(html).toContain(">C</span>");
    expect(html).toContain('role="status"');
    expect(html).toMatch(/Her 2D model isn(?:'|&#x27;)t built yet\. Run <code>npm run live2d:rigs<\/code>\./);
  });

  it("names her while loading and stays quiet with no note", () => {
    expect(renderToStaticMarkup(createElement(StageSigil, { agent: ellie, note: "loading" }))).toContain("Capella is getting ready…");
    expect(renderToStaticMarkup(createElement(StageSigil, { agent: ellie }))).not.toContain("sigil-note");
  });
});
