import { PublicFormView } from '@/components/workspace/database/views/PublicFormView';

type Props = { params: Promise<{ token: string }> };

export default async function PublicFormPage({ params }: Props) {
  const { token } = await params;
  return <PublicFormView token={token} />;
}
