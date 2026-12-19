import { describe, expect, it } from "bun:test";

import { cloudDeploymentHref } from "./cloud-links";

const DEPLOYMENT_ID = "d0de0000-0005-4000-8000-000000000001";

describe("cloudDeploymentHref", () => {
  it("links to the deployment under its site on the default cloud console", () => {
    expect(
      cloudDeploymentHref({
        group: "alpha",
        site: "alpha-web",
        id: DEPLOYMENT_ID,
      }),
    ).toBe(
      `https://cloud.denizlg24.com/g/alpha/Deniz.Web/sites/alpha-web/deployments/${DEPLOYMENT_ID}`,
    );
  });

  it("encodes each path segment", () => {
    expect(
      cloudDeploymentHref({ group: "a b", site: "x/y", id: "1?2#3" }),
    ).toBe(
      "https://cloud.denizlg24.com/g/a%20b/Deniz.Web/sites/x%2Fy/deployments/1%3F2%233",
    );
  });
});
