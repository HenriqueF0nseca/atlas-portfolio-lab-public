'use client';

import {createContext, useContext, useState, type ReactNode} from 'react';

const PrivacyContext = createContext({hidden: false, setHidden: (_hidden: boolean) => {}});

export function PortfolioPrivacyProvider({children}: {children: ReactNode}) {
  const [hidden, setHidden] = useState(false);
  return <PrivacyContext.Provider value={{hidden, setHidden}}>{children}</PrivacyContext.Provider>;
}

export function usePortfolioPrivacy() {
  return useContext(PrivacyContext);
}

export function PortfolioValues({children}: {children: ReactNode}) {
  const {hidden} = usePortfolioPrivacy();
  return hidden ? <section className="panel">
    <p>Valores da carteira ocultos.</p>
  </section> : children;
}
