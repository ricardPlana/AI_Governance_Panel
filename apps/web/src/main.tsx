import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';

import { App } from './App';
import { LangProvider } from './i18n';
import './theme.css';

const client = new QueryClient({
  defaultOptions: {
    queries: {
      // The panel is refreshed by a nightly collection; re-fetching on every window focus would
      // be requests spent to redisplay the same numbers.
      staleTime: 5 * 60 * 1000,
      refetchOnWindowFocus: false,
      retry: (failureCount, error) => {
        // A 403 is an answer, not a transient failure — retrying it just delays the message.
        const status = (error as { status?: number }).status;
        if (status === 403 || status === 404) return false;
        return failureCount < 2;
      },
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <LangProvider>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </LangProvider>
    </QueryClientProvider>
  </StrictMode>,
);
