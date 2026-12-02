import CashMovements from '../../components/CashMovements';
import AtlasSettings from '../../components/AtlasSettings';
import InvestmentPlanning from '../../components/InvestmentPlanning';
import ManualWealth from '../../components/ManualWealth';
import PaymentNotifications from '../../components/PaymentNotifications';
import PersonalCash from '../../components/PersonalCash';
import PortfolioAnalysis from '../../components/PortfolioAllocation';
import PortfolioDividends from '../../components/PortfolioDividends';
import PortfolioPerformance from '../../components/PortfolioPerformance';
import {notFound} from 'next/navigation';
import {Portfolio,Search,Transactions,Watchlist} from '../../components/Lab';
import {PortfolioValues} from '../../components/PortfolioPrivacy';
import {displayCurrency} from '../../components/displayCurrency';

export default async function Page({params, searchParams}: {
  params: Promise<{section: string}>;
  searchParams: Promise<{account?: string; currency?: string; instrument?: string}>;
}) {
  const {section} = await params;
  const query = await searchParams;
  const account = typeof query.account === 'string' ? query.account : undefined;
  const instrument = typeof query.instrument === 'string' ? query.instrument : undefined;
  const currencyHint = query.currency === 'USD' ? undefined : displayCurrency(query.currency);
  const currency = currencyHint ?? 'USD';
  switch (section) {
    case 'analysis':
      return <PortfolioValues><PortfolioAnalysis key={account} account={account} initialCurrency={currency}/></PortfolioValues>;
    case 'deep-dive':
      return <PortfolioValues><PortfolioAnalysis key={account} account={account} initialCurrency={currency} deepDive/></PortfolioValues>;
    case 'performance':
      return <PortfolioValues><PortfolioPerformance key={account} account={account} initialCurrency={currency}/></PortfolioValues>;
    case 'dividends':
      return <PortfolioDividends key={account} account={account} currency={currency}/>;
    case 'portfolio':
      return <Portfolio initialAccount={account} initialCurrency={currency}/>;
    case 'transactions':
      return <Transactions key={JSON.stringify([account, instrument])} account={account} instrument={instrument} currency={currencyHint}/>;
    case 'movements':
      return <PortfolioValues><CashMovements key={account} account={account} currency={currencyHint}/></PortfolioValues>;
    case 'personal-cash':
      return <PortfolioValues><PersonalCash/></PortfolioValues>;
    case 'search':
      return <Search/>;
    case 'watchlist':
      return <Watchlist/>;
    case 'settings':
      return <AtlasSettings hostedAccess={process.env.ATLAS_INVITES === '1'}/>;
    case 'planning':
      return <PortfolioValues><InvestmentPlanning/></PortfolioValues>;
    case 'wealth':
      return <PortfolioValues><ManualWealth/></PortfolioValues>;
    case 'notifications':
      return <PortfolioValues><PaymentNotifications/></PortfolioValues>;
    default:
      notFound();
  }
}
