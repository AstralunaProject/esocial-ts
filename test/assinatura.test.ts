import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { assinarEvento, certificadoDaAssinatura, verificarAssinatura } from "../src/assinatura.ts";
import { carregarCertificado } from "../src/certificado.ts";
import { ErroEsocial } from "../src/erros.ts";
import { validarEvento } from "../src/validacao.ts";
import { certificado, certificadoAutoassinado, fixture, s1000 } from "./helpers.ts";

describe("carregarCertificado", () => {
  it("lê PKCS#12 moderno (AES) e legado (3DES/RC2)", () => {
    for (const arquivo of ["certificado-teste.pfx", "certificado-legado.pfx"]) {
      const c = carregarCertificado(fixture(arquivo), "senha-teste");
      assert.equal(c.titular, "EMPRESA TESTE LTDA:12ABC34501DE35");
      assert.equal(c.documento, "12ABC34501DE35");
      assert.match(c.chavePrivadaPem, /BEGIN RSA PRIVATE KEY/);
    }
  });

  it("extrai o CPF de um e-CPF", () => {
    assert.equal(carregarCertificado(fixture("certificado-cpf.pfx"), "senha-teste").documento, "12345678909");
  });

  it("explica senha incorreta", () => {
    assert.throws(() => carregarCertificado(fixture("certificado-teste.pfx"), "errada"), /senha incorreta/);
  });
});

describe("assinarEvento", () => {
  const assinado = assinarEvento(s1000(), certificado());

  it("segue o padrão do MOD §6.7", () => {
    assert.match(assinado, /<\/evtInfoEmpregador><Signature xmlns="http:\/\/www\.w3\.org\/2000\/09\/xmldsig#">/);
    assert.ok(assinado.endsWith("</Signature></eSocial>"));
    for (const trecho of [
      '<CanonicalizationMethod Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"/>',
      '<SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/>',
      '<Reference URI=""><Transforms><Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"/><Transform Algorithm="http://www.w3.org/TR/2001/REC-xml-c14n-20010315"/></Transforms>',
      '<DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/>',
    ]) {
      assert.ok(assinado.includes(trecho), trecho);
    }
    assert.match(assinado, /<KeyInfo><X509Data><X509Certificate>[A-Za-z0-9+/=]+<\/X509Certificate><\/X509Data><\/KeyInfo>/);
    assert.ok(!assinado.includes("<?xml"));
  });

  it("não altera o conteúdo do evento", () => {
    assert.ok(assinado.startsWith(s1000().replace(/<\/eSocial>$/, "")));
  });

  it("passa no XSD com a assinatura", async () => {
    assert.deepEqual(await validarEvento(assinado), { valido: true, erros: [] });
  });

  it("verifica a assinatura e detecta adulteração", () => {
    assert.equal(verificarAssinatura(assinado), true);
    assert.equal(verificarAssinatura(assinado.replace("<classTrib>99<", "<classTrib>01<")), false);
    assert.equal(verificarAssinatura(s1000()), false);
  });

  it("aceita evento com declaração XML e recusa reassinar ou usar certificado vencido", () => {
    assert.ok(verificarAssinatura(assinarEvento(`<?xml version="1.0" encoding="UTF-8"?>${s1000()}`, certificado())));
    assert.throws(() => assinarEvento(assinado, certificado()), ErroEsocial);
    assert.throws(() => assinarEvento(s1000(), certificado(), { agora: new Date("2040-01-01") }), /vencido/);
  });
});

describe("quem assinou", () => {
  const original = assinarEvento(s1000(), certificado());
  const intruso = certificadoAutoassinado("OUTRA EMPRESA LTDA:98765432000198");
  const reassinado = assinarEvento(s1000(), intruso);

  it("lê titular, documento e validade do certificado embutido", () => {
    const dados = certificadoDaAssinatura(original);
    assert.equal(dados?.titular, "EMPRESA TESTE LTDA:12ABC34501DE35");
    assert.equal(dados?.documento, "12ABC34501DE35");
    assert.equal(dados?.certificadoBase64, certificado().certificadoBase64);
    assert.equal(certificadoDaAssinatura(s1000()), null);
  });

  it("sem assinante esperado, um evento reassinado por outro certificado passa", () => {
    assert.equal(verificarAssinatura(reassinado), true);
  });

  it("com o CNPJ esperado, recusa o evento assinado por outro titular", () => {
    for (const documento of ["12ABC34501DE35", "12.ABC.345/01DE-35", "12abc345"]) {
      assert.equal(verificarAssinatura(original, { documento }), true, documento);
      assert.equal(verificarAssinatura(reassinado, { documento }), false, documento);
    }
    assert.equal(verificarAssinatura(original, { documento: "12ABC34501DE" }), false);
    assert.equal(verificarAssinatura(original, { documento: "" }), false);
  });

  it("com o certificado esperado, recusa até um certificado com o mesmo nome", () => {
    const sosia = assinarEvento(s1000(), certificadoAutoassinado("EMPRESA TESTE LTDA:12ABC34501DE35"));
    assert.equal(verificarAssinatura(sosia, { documento: "12ABC34501DE35" }), true);
    assert.equal(verificarAssinatura(sosia, { certificado: certificado() }), false);
    assert.equal(verificarAssinatura(original, { certificado: certificado() }), true);
    assert.equal(verificarAssinatura(original, { certificado: certificado().certificadoBase64 }), true);
  });

  it("assinatura adulterada continua falsa com qualquer assinante esperado", () => {
    const adulterado = original.replace("<classTrib>99<", "<classTrib>01<");
    assert.equal(verificarAssinatura(adulterado, { documento: "12ABC34501DE35", certificado: certificado() }), false);
  });
});
