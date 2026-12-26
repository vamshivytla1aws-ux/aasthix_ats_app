import PublicOfferSignPage from "@/components/offers/PublicOfferSignPage";

export const dynamic = "force-dynamic";

export default function PublicOfferPage({ params }: { params: { token: string } }) {
  return <PublicOfferSignPage token={params.token} />;
}
