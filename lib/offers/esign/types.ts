export type EsignProviderId = "built_in" | "zoho_sign" | "docusign";

export type EsignCreateEnvelopeInput = {
  offerId: number;
  offerRef: string;
  subject: string;
  candidateName: string;
  candidateEmail: string;
  pdfBuffer: Buffer;
  filename: string;
  expiryDays?: number;
  signingUrl?: string;
};

export type EsignCreateEnvelopeResult = {
  provider: EsignProviderId;
  envelopeId: string;
  status: "sent" | "error";
  signingUrl: string | null;
  error?: string;
};

export type EsignWebhookParsedEvent = {
  externalEventId: string;
  envelopeId: string;
  eventType: string;
  mappedStatus: "viewed" | "signed" | "declined" | "expired" | "withdrawn" | null;
  signerName?: string | null;
  reason?: string | null;
};

export type EsignRuntimeStatus = {
  defaultProvider: EsignProviderId;
  providers: {
    built_in: { configured: true; label: string };
    zoho_sign: { configured: boolean; baseUrl: string; webhookConfigured: boolean; label: string };
    docusign: { configured: boolean; baseUrl: string; webhookConfigured: boolean; label: string };
  };
};
