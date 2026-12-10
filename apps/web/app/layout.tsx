import './style.css';
import Link from 'next/link';
import Shortcuts from '../components/Shortcuts';
import AtlasNavigation from '../components/AtlasNavigation';
import AtlasHeader from '../components/AtlasHeader';
import {AtlasThemeBootstrap} from '../components/AtlasTheme';
import {PortfolioPrivacyProvider} from '../components/PortfolioPrivacy';
export const viewport = {width: 'device-width', initialScale: 1, viewportFit: 'cover'} as const;
export const metadata = {
  title: 'Atlas Portfolio Lab',
  description: 'Laboratório independente de acompanhamento de investimentos',
  manifest: '/manifest.webmanifest',
  icons: {icon: '/atlas-192.png', apple: '/atlas-192.png'},
  appleWebApp: {capable: true, title: 'Atlas'},
  other: {'apple-mobile-web-app-capable': 'yes'},
};
export default function Layout({children}:{children:React.ReactNode}) {
  return <html lang="pt-PT" suppressHydrationWarning><head><AtlasThemeBootstrap/></head><body><PortfolioPrivacyProvider>
    <a className="skip-link" href="#atlas-content">Saltar para o conteúdo</a>
    <aside className="atlas-sidebar"><Link className="brand" href="/portfolio">◈ ATLAS<span>PORTFOLIO LAB</span></Link>
      <AtlasNavigation/>
    </aside>
    <main>
      <AtlasHeader hostedAccess={process.env.ATLAS_INVITES === '1'}/>
      <Shortcuts/>
      <div id="atlas-content" tabIndex={-1}>{children}</div>
    </main>
  </PortfolioPrivacyProvider></body></html>;
}
