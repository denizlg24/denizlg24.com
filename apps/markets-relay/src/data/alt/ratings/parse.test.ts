import { describe, expect, test } from "bun:test";
import {
  pairRatings,
  periodicRatings,
  type Statement,
  termSheetRatings,
} from "./parse";

type Grade = Pick<Statement, "agency" | "rating">;

const grades = (found: Grade[]) =>
  [...new Set(found.map(({ agency, rating }) => `${agency} ${rating}`))].sort();

const sheet = (title: string, ratings: string) =>
  `<html><body><p><b>Pricing Term Sheet</b></p><p>Dated March 3, 2026</p>
<table>
<tr><td>Issuer:</td><td>Acme Corporation</td></tr>
<tr><td>Title of Securities:</td><td>${title}</td></tr>
${ratings}
<tr><td>Principal Amount:</td><td>$1,000,000,000</td></tr>
<tr><td>Maturity Date:</td><td>March 15, 2036</td></tr>
<tr><td>Coupon:</td><td>4.500%</td></tr>
</table></body></html>`;

const SENIOR = "4.500% Senior Notes due 2036";
const row = (label: string, value: string) =>
  `<tr><td>${label}</td><td>${value}</td></tr>`;
const anticipated = row(
  "Anticipated Ratings ** :",
  "Aa2 (Moody's Investors Service, Inc.) AA- (S&amp;P Global Ratings)",
);
const disclaimer =
  "<p>** A securities rating is not a recommendation to buy, sell or hold securities and may be subject to revision or withdrawal at any time.</p>";

const moodysScale = [
  "Aaa",
  ...["Aa", "A", "Baa", "Ba", "B", "Caa"].flatMap((letter) =>
    [1, 2, 3].map((notch) => `${letter}${notch}`),
  ),
];
const letterScale = [
  "AAA",
  ...["AA", "A", "BBB", "BB", "B"].flatMap((letter) => [
    `${letter}+`,
    letter,
    `${letter}-`,
  ]),
];

describe("pairRatings", () => {
  test("pairs a grade with the agency in the parentheses after it", () => {
    expect(
      grades(
        pairRatings(
          "Anticipated Ratings ** : Aa2 (Moody's Investors Service, Inc.) AA- (S&P Global Ratings)",
        ),
      ),
    ).toEqual(["Moody's Aa2", "S&P AA-"]);
  });

  test("pairs a slash-separated list by position, with outlooks", () => {
    const found = pairRatings(
      "Expected Ratings (Moody's / S&P / Fitch): A1 (stable) / A+ (stable) / AA- (stable)",
    );
    expect(grades(found)).toEqual(["Fitch AA-", "Moody's A1", "S&P A+"]);
    expect(found).toHaveLength(3);
    for (const { outlook } of found) expect(outlook).toMatch(/^stable$/i);
  });

  test("keeps each agency's own outlook in a positional list", () => {
    const found = pairRatings(
      "Expected Ratings (Moody's / S&P / Fitch): Baa1 (negative) / BBB+ (stable) / A- (positive)",
    );
    const outlooks = Object.fromEntries(
      found.map(({ agency, outlook }) => [agency, outlook?.toLowerCase()]),
    );
    expect(outlooks).toEqual({
      "Moody's": "negative",
      "S&P": "stable",
      Fitch: "positive",
    });
  });

  test("follows the listed order of the agencies, not a fixed one", () => {
    expect(
      grades(pairRatings("Ratings (Fitch / S&P / Moody's): AA- / A+ / A1")),
    ).toEqual(["Fitch AA-", "Moody's A1", "S&P A+"]);
  });

  test("pairs an agency with the grade after its colon", () => {
    expect(grades(pairRatings("Ratings: Moody's: Baa2; S&P: BBB"))).toEqual([
      "Moody's Baa2",
      "S&P BBB",
    ]);
  });

  test("leaves the outlook null when none is stated", () => {
    const found = pairRatings("Ratings (Moody's / S&P): Aa2 / AA-");
    expect(found).toHaveLength(2);
    for (const { outlook } of found) expect(outlook).toBeNull();
  });

  test.each(moodysScale)("accepts %s as a Moody's grade", (grade) => {
    expect(grades(pairRatings(`Expected Ratings: Moody's: ${grade}`))).toEqual([
      `Moody's ${grade}`,
    ]);
  });

  test.each(letterScale)("accepts %s as an S&P and a Fitch grade", (grade) => {
    expect(
      grades(
        pairRatings(`Expected Ratings (S&P / Fitch): ${grade} / ${grade}`),
      ),
    ).toEqual([`Fitch ${grade}`, `S&P ${grade}`]);
  });

  test("never gives Moody's a grade from the S&P scale", () => {
    for (const grade of ["AA-", "AAA", "BBB+", "BB"]) {
      expect(pairRatings(`Expected Ratings: ${grade} (Moody's)`)).toEqual([]);
      expect(pairRatings(`Expected Ratings: Moody's: ${grade}`)).toEqual([]);
    }
  });

  test("never gives S&P or Fitch a grade from the Moody's scale", () => {
    for (const grade of ["Aa2", "Aaa", "Baa1", "A1"]) {
      for (const agency of ["S&P", "Fitch"]) {
        expect(pairRatings(`Expected Ratings: ${grade} (${agency})`)).toEqual(
          [],
        );
        expect(pairRatings(`Expected Ratings: ${agency}: ${grade}`)).toEqual(
          [],
        );
      }
    }
  });

  test("never returns short-term ratings", () => {
    for (const passage of [
      "Ratings (Moody's / S&P / Fitch): P-1 / A-1 / F1",
      "Ratings: P-1 (Moody's) A-1 (S&P) F1 (Fitch)",
      "Ratings: Moody's: P-1; S&P: A-1+; Fitch: F1+",
      "Ratings: Moody's: P-2; S&P: A-2; Fitch: F2",
    ])
      expect(pairRatings(passage)).toEqual([]);
  });

  test("finds nothing in empty text", () => {
    expect(pairRatings("")).toEqual([]);
  });
});

describe("termSheetRatings", () => {
  test("reads the anticipated ratings line", () => {
    const found = termSheetRatings(sheet(SENIOR, anticipated));
    expect(grades(found)).toEqual(["Moody's Aa2", "S&P AA-"]);
    expect(found).toHaveLength(2);
  });

  test("quotes the filing verbatim, with the grade in the quote", () => {
    const line =
      "Anticipated Ratings ** : Aa2 (Moody's Investors Service, Inc.) AA- (S&P Global Ratings)";
    const found = termSheetRatings(
      `<p>Issuer: Acme Corporation</p><p>Securities: ${SENIOR}</p><p>${line.replace("&", "&amp;")}</p>`,
    );
    expect(found).toHaveLength(2);
    const source = `Issuer: Acme Corporation Securities: ${SENIOR} ${line}`;
    for (const { quote, rating } of found) {
      expect(quote).toContain(rating);
      expect(source).toContain(quote.replace(/\s+/g, " ").trim());
    }
  });

  test("reads typographic apostrophes and entities as EDGAR writes them", () => {
    expect(
      grades(
        termSheetRatings(
          sheet(
            SENIOR,
            row(
              "Expected Ratings (Moody&#8217;s&nbsp;/ S&#38;P / Fitch)*:",
              "A1&nbsp;(stable) / A+&nbsp;(stable) / AA-&nbsp;(stable)",
            ),
          ),
        ),
      ),
    ).toEqual(["Fitch AA-", "Moody's A1", "S&P A+"]);
  });

  test("finds nothing in the disclaimer alone", () => {
    expect(termSheetRatings(disclaimer)).toEqual([]);
    expect(termSheetRatings(sheet(SENIOR, "") + disclaimer)).toEqual([]);
  });

  test("adds nothing for a disclaimer below the ratings", () => {
    expect(
      grades(termSheetRatings(sheet(SENIOR, anticipated) + disclaimer)),
    ).toEqual(["Moody's Aa2", "S&P AA-"]);
  });

  test.each([
    "Depositary Shares, Each Representing a 1/1,000th Interest in a Share of 5.000% Series B Preferred Stock",
    "5.250% Subordinated Notes due 2036",
    "5.250% Fixed-to-Floating Rate Junior Subordinated Notes due 2056",
    "4.500% Senior Secured Notes due 2036",
  ])("finds nothing in a term sheet for %s", (title) => {
    expect(termSheetRatings(sheet(title, anticipated))).toEqual([]);
  });

  test.each([
    "4.500% Senior Unsecured Notes due 2036",
    "4.500% Senior Unsecured and Unsubordinated Notes due 2036",
  ])("reads the ratings of %s", (title) => {
    expect(grades(termSheetRatings(sheet(title, anticipated)))).toEqual([
      "Moody's Aa2",
      "S&P AA-",
    ]);
  });

  test("finds nothing in an empty document", () => {
    expect(termSheetRatings("")).toEqual([]);
  });
});

describe("periodicRatings", () => {
  const filing = (body: string) =>
    `<html><body><p>Liquidity and Capital Resources</p><p>We had cash of $4.2 billion at December 31, 2025.</p>${body}<p>Critical Accounting Estimates</p></body></html>`;

  test("reads a credit ratings table with a row per agency", () => {
    const table = filing(`<p>Our credit ratings at December 31, 2025 were:</p>
<table>
<tr><td>Rating Agency</td><td>Long-term senior unsecured debt</td><td>Commercial paper</td><td>Outlook</td></tr>
<tr><td>Moody's</td><td>A2</td><td>P-1</td><td>Stable</td></tr>
<tr><td>S&amp;P</td><td>A</td><td>A-1</td><td>Stable</td></tr>
<tr><td>Fitch</td><td>A+</td><td>F1</td><td>Negative</td></tr>
</table>`);
    expect(grades(periodicRatings(table))).toEqual([
      "Fitch A+",
      "Moody's A2",
      "S&P A",
    ]);
  });

  test("reads a credit ratings table with a column per agency", () => {
    const table = filing(`<p>Our credit ratings at December 31, 2025 were:</p>
<table>
<tr><td></td><td>Moody's</td><td>S&amp;P</td><td>Fitch</td></tr>
<tr><td>Long-term senior unsecured debt</td><td>A2</td><td>A</td><td>A+</td></tr>
<tr><td>Commercial paper</td><td>P-1</td><td>A-1</td><td>F1</td></tr>
<tr><td>Outlook</td><td>Stable</td><td>Stable</td><td>Negative</td></tr>
</table>`);
    expect(grades(periodicRatings(table))).toEqual([
      "Fitch A+",
      "Moody's A2",
      "S&P A",
    ]);
  });

  test("reads a sentence that names the agencies", () => {
    const found = periodicRatings(
      filing(
        "<p>As of December 31, 2025, our long-term senior unsecured debt was rated A1 by Moody's, A+ by S&amp;P and AA- by Fitch.</p>",
      ),
    );
    expect(grades(found)).toEqual(["Fitch AA-", "Moody's A1", "S&P A+"]);
    for (const { quote, rating } of found) expect(quote).toContain(rating);
  });

  test("finds nothing in text that explains the scale", () => {
    expect(
      periodicRatings(
        filing(
          "<p>Credit ratings are opinions of an agency. S&amp;P's long-term ratings range from AAA to D and Moody's long-term ratings range from Aaa to C.</p>",
        ),
      ),
    ).toEqual([]);
  });

  test.each([
    "The interest rate on the notes increases if our senior unsecured debt is rated below Baa3 by Moody's or below BBB- by S&amp;P.",
    "The credit agreement requires us to maintain a rating of at least BBB- by S&amp;P and Baa3 by Moody's.",
    "We are required to maintain a rating of at least BBB-.",
    "We would have to post collateral in the event our long-term ratings are downgraded to Ba1 by Moody's or BB+ by S&amp;P.",
    "We would have to post collateral in the event our long-term ratings are downgraded to Ba1.",
  ])("finds nothing in a threshold or trigger: %s", (sentence) => {
    expect(periodicRatings(filing(`<p>${sentence}</p>`))).toEqual([]);
  });

  test("reads a plain statement of two agencies' grades", () => {
    expect(
      grades(
        periodicRatings(
          filing(
            "<p>Our long-term debt is rated A1 by Moody's and A+ by S&amp;P.</p>",
          ),
        ),
      ),
    ).toEqual(["Moody's A1", "S&P A+"]);
  });

  const stated = "Our long-term debt is rated A1 by Moody's and A+ by S&amp;P.";
  const trigger =
    "The interest rate on the notes increases if our senior unsecured debt is rated below Baa3 by Moody's or below BBB- by S&amp;P.";

  test.each([
    ["before", `<p>${stated} ${trigger}</p>`],
    ["after", `<p>${trigger} ${stated}</p>`],
    ["in a paragraph before", `<p>${stated}</p><p>${trigger}</p>`],
    ["in a paragraph after", `<p>${trigger}</p><p>${stated}</p>`],
  ])("reads only the stated grades given %s a trigger", (_, body) => {
    expect(grades(periodicRatings(filing(body)))).toEqual([
      "Moody's A1",
      "S&P A+",
    ]);
  });

  test("finds nothing when only commercial paper is rated", () => {
    expect(
      periodicRatings(
        filing(
          "<p>Our commercial paper is rated P-1 by Moody's, A-1 by S&amp;P and F1 by Fitch.</p>",
        ),
      ),
    ).toEqual([]);
  });

  test("finds nothing in a filing without credit ratings", () => {
    expect(periodicRatings(filing(""))).toEqual([]);
    expect(periodicRatings("")).toEqual([]);
  });
});
