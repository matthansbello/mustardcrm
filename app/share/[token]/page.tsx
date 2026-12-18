import { PublicPageView } from '@/components/workspace/page/PublicPageView';

type Props = { params: Promise<{ token: string }>; searchParams: Promise<{ p?: string }> };

export default async function SharePage({ params, searchParams }: Props) {
  const { token } = await params;
  const { p } = await searchParams;
  return <PublicPageView token={token} subPageId={p || null} />;
}
