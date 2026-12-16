import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "../web/src/Markdown";

const render = (text: string, path = "decisions/0001-x.md") =>
  renderToStaticMarkup(
    <StaticRouter location="/knowledge">
      <Markdown text={text} path={path} />
    </StaticRouter>,
  );

describe("knowledge Markdown renderer", () => {
  it("shows raw HTML as text and follows only safe links", () => {
    const html = render(
      [
        "<script>alert(1)</script> <img src=x onerror=alert(1)>",
        "[bad](javascript:alert(1)) [data](data:text/html,x) [up](../../etc/passwd) [abs](/etc/passwd)",
        "[ok](https://example.com/a) [page](../people.md) [dir](../runbooks/)",
      ].join("\n\n"),
    );
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toMatch(/href="(javascript|data):/i);
    expect(html).not.toContain("etc/passwd\"");
    expect(html).toContain('href="https://example.com/a"');
    expect(html).toContain('rel="noreferrer noopener"');
    expect(html).toContain('href="/knowledge/people.md"');
    expect(html).toContain("/knowledge?q=in%3Arunbooks");
  });

  it("renders front matter away, headings, lists, code and tables", () => {
    const html = render("---\ntitle: T\n---\n# Head\n\n- a\n- b\n\n```\ncode <b>\n```\n\n| A | B |\n| - | - |\n| 1 | `x` |\n");
    expect(html).not.toContain("title: T");
    expect(html).toContain("<h1>Head</h1>");
    expect(html).toContain("<li>a</li>");
    expect(html).toContain("code &lt;b&gt;");
    expect(html).toContain("<th>A</th>");
    expect(html).toContain("<code>x</code>");
  });
});
