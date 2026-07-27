// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import Home from "@/app/page";

// Not a test of Next: it proves the test stack is wired — the runner resolves
// the `@/*` alias, handles TSX, and provides a DOM — so passing on zero tests
// can never silently mean a broken runner.
describe("Home", () => {
  it("renders the Product heading", () => {
    render(<Home />);

    expect(
      screen.getByRole("heading", { name: "agentic-loop" }),
    ).toBeInTheDocument();
  });
});
