import { describe, expect, it } from "vitest";

import {
  assertLiveExecutionAuthorized,
  getAiFingerprintKeyVersion,
  getAiFingerprintSecret,
  readAiLiveConfig,
} from "@/server/ai/config";
import { AiError } from "@/server/ai/errors";

describe("AI config gates", () => {
  it("fails closed when live execution is disabled by default", () => {
    const config = readAiLiveConfig({});
    expect(config.liveExecutionEnabled).toBe(false);
    expect(() => assertLiveExecutionAuthorized(config)).toThrowError(AiError);
    expect(() => assertLiveExecutionAuthorized(config)).toThrow(
      expect.objectContaining({ code: "live_execution_disabled" }),
    );
  });

  it("rejects malformed boolean configuration", () => {
    expect(() => readAiLiveConfig({ AI_LIVE_EXECUTION_ENABLED: "yes" })).toThrow(
      expect.objectContaining({ code: "invalid_configuration" }),
    );
  });

  it("rejects malformed paid spend ceiling", () => {
    expect(() => readAiLiveConfig({ AI_PAID_SPEND_CEILING_MICROS: "-1" })).toThrow(
      expect.objectContaining({ code: "invalid_configuration" }),
    );
  });

  it("requires explicit zero paid ceiling and verified free-credit controls", () => {
    const config = readAiLiveConfig({
      AI_LIVE_EXECUTION_ENABLED: "true",
      AI_PAID_SPEND_CEILING_MICROS: "0",
      AI_FREE_CREDIT_EVALUATION_APPROVED: "true",
      AI_FREE_CREDIT_PRIVACY_VERIFIED: "true",
      AI_FREE_CREDIT_CHARGE_PROTECTION_VERIFIED: "true",
      AI_GATEWAY_API_KEY: "test-key",
    });

    expect(() => assertLiveExecutionAuthorized(config)).not.toThrow();
  });

  it("rejects live execution when any free-credit verification is missing", () => {
    const config = readAiLiveConfig({
      AI_LIVE_EXECUTION_ENABLED: "true",
      AI_PAID_SPEND_CEILING_MICROS: "0",
      AI_FREE_CREDIT_EVALUATION_APPROVED: "true",
      AI_FREE_CREDIT_PRIVACY_VERIFIED: "false",
      AI_FREE_CREDIT_CHARGE_PROTECTION_VERIFIED: "true",
      AI_GATEWAY_API_KEY: "test-key",
    });

    expect(() => assertLiveExecutionAuthorized(config)).toThrow(
      expect.objectContaining({ code: "live_execution_not_authorized" }),
    );
  });

  it("rejects live execution when paid ceiling is non-zero", () => {
    const config = readAiLiveConfig({
      AI_LIVE_EXECUTION_ENABLED: "true",
      AI_PAID_SPEND_CEILING_MICROS: "1",
      AI_FREE_CREDIT_EVALUATION_APPROVED: "true",
      AI_FREE_CREDIT_PRIVACY_VERIFIED: "true",
      AI_FREE_CREDIT_CHARGE_PROTECTION_VERIFIED: "true",
      AI_GATEWAY_API_KEY: "test-key",
    });

    expect(() => assertLiveExecutionAuthorized(config)).toThrow(
      expect.objectContaining({ code: "live_execution_not_authorized" }),
    );
  });

  it("requires a gateway key when live execution is otherwise configured", () => {
    const config = readAiLiveConfig({
      AI_LIVE_EXECUTION_ENABLED: "true",
      AI_PAID_SPEND_CEILING_MICROS: "0",
      AI_FREE_CREDIT_EVALUATION_APPROVED: "true",
      AI_FREE_CREDIT_PRIVACY_VERIFIED: "true",
      AI_FREE_CREDIT_CHARGE_PROTECTION_VERIFIED: "true",
    });

    expect(() => assertLiveExecutionAuthorized(config)).toThrow(
      expect.objectContaining({ code: "invalid_configuration" }),
    );
  });

  it("requires a strong fingerprint secret", () => {
    expect(() => getAiFingerprintSecret({})).toThrow(
      expect.objectContaining({ code: "invalid_configuration" }),
    );
    expect(
      getAiFingerprintSecret({
        AI_FINGERPRINT_SECRET: "a-very-long-test-secret-that-is-at-least-32-chars",
      }),
    ).toContain("test-secret");
  });

  it("defaults fingerprint key version", () => {
    expect(getAiFingerprintKeyVersion({})).toBe("v1");
  });
});
