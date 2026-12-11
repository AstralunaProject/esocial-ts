import forge from "node-forge";
import { SignedXml } from "xml-crypto";
import { dadosDoCertificado, type Certificado, type DadosCertificado } from "./certificado.ts";
import { ErroEsocial } from "./erros.ts";
import { limparInscricao } from "./id.ts";

const C14N = "http://www.w3.org/TR/2001/REC-xml-c14n-20010315";
const ENVELOPED = "http://www.w3.org/2000/09/xmldsig#enveloped-signature";
const RSA_SHA256 = "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256";
const SHA256 = "http://www.w3.org/2001/04/xmlenc#sha256";

function semDeclaracao(xml: string) {
  return xml.replace(/^﻿?\s*<\?xml[^>]*\?>\s*/, "");
}

/**
 * Assina o evento conforme o MOD §6.7: XMLDSig enveloped, C14N, RSA-SHA256,
 * Reference URI="" e KeyInfo apenas com X509Certificate.
 * A <Signature> é anexada como último filho de <eSocial>.
 */
export function assinarEvento(xml: string, certificado: Certificado, { agora = new Date() } = {}) {
  if (agora > certificado.validoAte) {
    throw new ErroEsocial(`certificado vencido em ${certificado.validoAte.toISOString().slice(0, 10)}`);
  }
  const documento = semDeclaracao(xml);
  if (documento.includes("<Signature")) throw new ErroEsocial("o evento já está assinado");

  const assinatura = new SignedXml({
    privateKey: certificado.chavePrivadaPem,
    canonicalizationAlgorithm: C14N,
    signatureAlgorithm: RSA_SHA256,
    getKeyInfoContent: () => `<X509Data><X509Certificate>${certificado.certificadoBase64}</X509Certificate></X509Data>`,
  });
  assinatura.addReference({ xpath: "/*", transforms: [ENVELOPED, C14N], digestAlgorithm: SHA256, isEmptyUri: true });
  assinatura.computeSignature(documento, { location: { reference: "/*", action: "append" } });
  return assinatura.getSignedXml();
}

/** Quem deve ter assinado o evento. */
export interface AssinanteEsperado {
  /**
   * CNPJ (14), CNPJ base (8) ou CPF (11) do titular do certificado, como no nome ICP-Brasil "NOME:DOCUMENTO".
   * Pontuação é ignorada.
   */
  documento?: string;
  /** O certificado exato: um `Certificado` carregado ou o base64 do X509Certificate. */
  certificado?: Pick<Certificado, "certificadoBase64"> | string;
}

function certificadoBase64Do(documento: string) {
  return /<X509Certificate>([^<]+)<\/X509Certificate>/.exec(documento)?.[1]?.replace(/\s/g, "");
}

/**
 * Lê o certificado embutido na assinatura do evento: titular, CNPJ/CPF e validade.
 * Devolve `null` se o evento não tem X509Certificate. Não confere a assinatura nem a cadeia ICP-Brasil.
 */
export function certificadoDaAssinatura(xml: string): DadosCertificado | null {
  const base64 = certificadoBase64Do(semDeclaracao(xml));
  if (!base64) return null;
  try {
    return dadosDoCertificado(forge.pki.certificateFromAsn1(forge.asn1.fromDer(forge.util.decode64(base64))));
  } catch {
    return null;
  }
}

function confereAssinante(dados: DadosCertificado, { documento, certificado }: AssinanteEsperado) {
  if (certificado !== undefined) {
    const esperado = (typeof certificado === "string" ? certificado : certificado.certificadoBase64).replace(/\s/g, "");
    if (dados.certificadoBase64 !== esperado) return false;
  }
  if (documento !== undefined) {
    const limpo = limparInscricao(documento);
    const doTitular = dados.documento ?? "";
    const confere = limpo.length === 8 ? doTitular.length === 14 && doTitular.startsWith(limpo) : doTitular === limpo;
    if (!limpo || !confere) return false;
  }
  return true;
}

/**
 * Confere a assinatura do evento com o certificado embutido em X509Certificate.
 *
 * Sem `esperado`, prova só que o evento não mudou depois de assinado: qualquer certificado, até um autoassinado,
 * produz uma assinatura válida. Para saber QUEM assinou, passe o CNPJ/CPF ou o certificado esperado.
 * A cadeia ICP-Brasil não é conferida; quem faz isso é o eSocial na recepção.
 */
export function verificarAssinatura(xml: string, esperado?: AssinanteEsperado) {
  const documento = semDeclaracao(xml);
  const base64 = certificadoBase64Do(documento);
  const assinaturaXml = /<Signature\b[\s\S]*<\/Signature>/.exec(documento)?.[0];
  if (!base64 || !assinaturaXml) return false;
  const pem = `-----BEGIN CERTIFICATE-----\n${base64.replace(/.{64}/g, "$&\n")}\n-----END CERTIFICATE-----\n`;
  const verificador = new SignedXml({ publicCert: pem });
  verificador.loadSignature(assinaturaXml);
  try {
    if (!verificador.checkSignature(documento)) return false;
  } catch {
    return false;
  }
  if (!esperado) return true;
  const dados = certificadoDaAssinatura(documento);
  return dados !== null && confereAssinante(dados, esperado);
}
