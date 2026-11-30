import { describe, expect, it } from "vitest";

import { redactSensitiveText, redactUrl, safeErrorDetails } from "@/lib/security/redaction";

describe("sensitive log redaction", () => {
  it("redacts auth query parameters", () => {
    const value = redactSensitiveText(
      "https://app.example/auth/callback?code=abc123&next=%2Fdashboard&state=ok",
    );

    expect(value).toContain("code=<redacted>");
    expect(value).toContain("next=%2Fdashboard");
    expect(value).not.toContain("abc123");
  });

  it("redacts Supabase implicit-flow fragments", () => {
    const value = redactSensitiveText(
      "https://app.example/#access_token=header.payload.signature&expires_at=1&refresh_token=refresh-value&token_type=bearer&type=signup",
    );

    expect(value).toContain("access_token=<redacted>");
    expect(value).toContain("refresh_token=<redacted>");
    expect(value).not.toContain("header.payload.signature");
    expect(value).not.toContain("refresh-value");
  });

  it("redacts bearer tokens, JWTs, Supabase keys, and cookies", () => {
    // Build the fixtures at runtime so secret scanners do not treat a fake
    // token-shaped literal as a committed credential.
    const fakeJwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJ0ZXN0In0", "signature"].join(".");
    const fakeSecretKey = ["sb", "secret", "test"].join("_");
    const value = redactSensitiveText(
      `Authorization: Bearer ${fakeJwt} ${fakeSecretKey} Cookie: sb-access-token=secret`,
    );

    expect(value).not.toContain(fakeJwt);
    expect(value).not.toContain(fakeSecretKey);
    expect(value).not.toContain("sb-access-token=secret");
    expect(value).toContain("<redacted>");
  });

  it("redacts signed-URL signatures", () => {
    const value = redactSensitiveText(
      "https://storage.example/source-files/object?token=signed-token&X-Amz-Signature=abc&X-Amz-Credential=credential",
    );

    expect(value).not.toContain("signed-token");
    expect(value).not.toContain("Signature=abc");
    expect(value).not.toContain("Credential=credential");
  });

  it("redacts JSON credential fields", () => {
    const value = redactSensitiveText(
      '{"access_token":"secret-access","refresh_token":"secret-refresh","code":"secret-code","tab":"sources"}',
    );

    expect(value).toContain('"access_token":"<redacted>"');
    expect(value).toContain('"refresh_token":"<redacted>"');
    expect(value).toContain('"code":"<redacted>"');
    expect(value).toContain('"tab":"sources"');
    expect(value).not.toContain("secret-access");
    expect(value).not.toContain("secret-refresh");
    expect(value).not.toContain("secret-code");
  });

  it("redacts personal identifiers and one-time codes", () => {
    const value = redactSensitiveText(
      "email=student@example.test&phone=%2B15555550100&otp=123456&tab=sources",
    );

    expect(value).toContain("email=<redacted>");
    expect(value).toContain("phone=<redacted>");
    expect(value).toContain("otp=<redacted>");
    expect(value).toContain("tab=sources");
    expect(value).not.toContain("student@example.test");
    expect(value).not.toContain("15555550100");
  });

  it("redacts URL userinfo passwords", () => {
    const value = redactSensitiveText("https://user:password@example.test/path");

    expect(value).not.toContain("password");
    expect(value).toContain("https://user:<redacted>@example.test/path");
  });

  it("redacts a URL without losing its safe path", () => {
    const value = redactUrl(
      "https://app.example/study-packs/123?access_token=secret&tab=sources#refresh_token=other",
    );

    expect(value).toContain("https://app.example/study-packs/123");
    expect(value).toContain("tab=sources");
    expect(value).not.toContain("secret");
    expect(value).not.toContain("other");
  });

  it("summarizes errors without headers or request bodies", () => {
    const error = Object.assign(new Error("Request failed for ?access_token=secret"), {
      code: "provider_error",
      digest: "digest-123",
      headers: { authorization: "Bearer secret" },
      body: { password: "secret" },
    });

    const details = safeErrorDetails(error);

    expect(details.message).toContain("access_token=<redacted>");
    expect(details.code).toBe("provider_error");
    expect(details.digest).toBe("digest-123");
    expect(JSON.stringify(details)).not.toContain("Bearer secret");
    expect(JSON.stringify(details)).not.toContain('"password"');
  });

  it("handles non-Error values", () => {
    expect(safeErrorDetails("token=secret")).toEqual({
      name: "UnknownError",
      message: "token=<redacted>",
    });
  });
});
