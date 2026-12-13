import { redirect } from 'next/navigation';

// An installation can switch account mode between build and startup.
export const dynamic = 'force-dynamic';

export default function Home() {
  redirect(process.env.TOMORROW_AUTHN_ENABLED === '1' ? '/tomorrow/workspace' : '/today');
}
