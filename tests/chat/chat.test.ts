import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../../src/app";
import { closeDatabase, hasTestDatabase, resetDatabase } from "../helpers/db";

const PASSWORD = "clave-segura-123";

// El register ya deja la sesión iniciada (cookie), así que alcanza con registrar.
async function loggedInAgent() {
  const agent = request.agent(app);
  const email = `chat${Date.now()}${Math.floor(Math.random() * 1000)}@test.com`;
  await agent
    .post("/api/auth/register")
    .send({ name: "Chat Test", email, password: PASSWORD });
  return agent;
}

function mockGemini(text: string) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    new Response(
      JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }),
      { status: 200 }
    )
  );
}

describe.skipIf(!hasTestDatabase)("POST /api/chat", () => {
  beforeEach(async () => {
    await resetDatabase();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await closeDatabase();
  });

  it("sin sesión responde 401", async () => {
    const res = await request(app).post("/api/chat").send({ message: "hola" });
    expect(res.status).toBe(401);
  });

  it("mensaje vacío responde 400", async () => {
    const agent = await loggedInAgent();
    const res = await agent.post("/api/chat").send({ message: "   " });
    expect(res.status).toBe(400);
  });

  it("mensaje de más de 500 caracteres responde 400", async () => {
    const agent = await loggedInAgent();
    const res = await agent.post("/api/chat").send({ message: "a".repeat(501) });
    expect(res.status).toBe(400);
  });

  it("devuelve la respuesta de Gemini", async () => {
    const agent = await loggedInAgent();
    mockGemini("Podés depositar desde la app.");
    const res = await agent.post("/api/chat").send({ message: "¿Cómo deposito?" });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ reply: "Podés depositar desde la app." });
  });

  it("envía las instrucciones fijas, el mensaje y thinking al mínimo", async () => {
    const agent = await loggedInAgent();
    const spy = mockGemini("ok");
    await agent.post("/api/chat").send({ message: "hola" });
    const body = JSON.parse(spy.mock.calls[0][1]!.body as string);
    expect(body.systemInstruction.parts[0].text).toContain("JettyWallet");
    expect(body.contents[0].parts[0].text).toBe("hola");
    expect(body.generationConfig.thinkingConfig).toEqual({ thinkingLevel: "minimal" });
  });

  it("si Gemini responde con error, responde 503", async () => {
    const agent = await loggedInAgent();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("error", { status: 500 }));
    const res = await agent.post("/api/chat").send({ message: "hola" });
    expect(res.status).toBe(503);
  });

  it("si se corta la red, responde 503 y no 500", async () => {
    const agent = await loggedInAgent();
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("fetch failed"));
    const res = await agent.post("/api/chat").send({ message: "hola" });
    expect(res.status).toBe(503);
  });

  it("los primeros 10 mensajes responden 200 y el 11 responde 429", async () => {
    const agent = await loggedInAgent();
    mockGemini("ok");
    for (let i = 0; i < 10; i++) {
      const res = await agent.post("/api/chat").send({ message: "hola" });
      expect(res.status).toBe(200);
    }
    const res = await agent.post("/api/chat").send({ message: "hola" });
    expect(res.status).toBe(429);
  });
});