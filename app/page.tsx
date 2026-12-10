import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'GFive Designers Couture, Kolkata',
  description: 'GFive Designers Couture Pvt. Ltd., Kolkata: designer unstitched suits (wholesale). Private work portal for GFive staff.',
  robots: { index: true, follow: false },
};

/**
 * Public home page: says plainly who runs this site and what it is for.
 * (A bare redirect from "/" to a login form looked like phishing to Google Safe Browsing.)
 */
export default function Home() {
  return (
    <main className="min-h-screen bg-cream text-ink">
      <header className="bg-weave text-ivory">
        <div className="mx-auto flex max-w-3xl items-center gap-4 px-5 py-8">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/logo-round.png" width={447} height={447} alt="GFive logo" className="size-16 rounded-full ring-1 ring-gold-400/50" />
          <div>
            <p className="eyebrow !text-gold-400">Glamour Grace Unlimited</p>
            <h1 className="font-display text-3xl font-semibold sm:text-4xl">GFive Designers Couture</h1>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-3xl space-y-5 px-5 py-8 text-[16px] leading-relaxed">
        <section className="card p-6">
          <h2 className="font-display text-2xl font-semibold">Who we are</h2>
          <p className="mt-2">
            GFive Designers Couture Pvt. Ltd. makes designer unstitched suits in Kolkata and sells them wholesale across India.
          </p>
          <p className="mt-3 text-muted">
            113, Park Street, Poddar Point, 3rd Floor, Kolkata 700016, India
            <br />
            Email: info@gfive.co.in · WhatsApp: +91 70444 40614 · Website: <a className="text-leaf-700 underline" href="https://www.gfive.co.in">www.gfive.co.in</a>
          </p>
        </section>

        <section className="card p-6">
          <h2 className="font-display text-2xl font-semibold">What this website is</h2>
          <p className="mt-2">
            This is GFive&apos;s own work portal. Our staff use it for orders, samples, design catalogue and job work with our karigars.
            Customers see our designs through links that we send them on WhatsApp. Customers never need to log in here.
          </p>
          <p className="mt-2 text-muted">
            We never ask anyone for bank, card or UPI details or passwords on this website.
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <Link href="/admin/login" className="btn btn-primary h-11 px-6">GFive staff login</Link>
            <Link href="/privacy" className="btn h-11 px-6">Privacy policy</Link>
          </div>
        </section>

        <p className="text-center text-xs text-muted">© GFive Designers Couture Pvt. Ltd., Kolkata</p>
      </div>
    </main>
  );
}
