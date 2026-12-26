import { render } from "@testing-library/react";
import type { ReactElement, ReactNode } from "react";

import { AppProviders } from "../app/providers";
import { SuspenseQueryBoundary } from "../shared/components/SuspenseQueryBoundary";

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <AppProviders>
      <SuspenseQueryBoundary errorMessage="テスト用エラー">{children}</SuspenseQueryBoundary>
    </AppProviders>
  );
}

export function renderWithProviders(ui: ReactElement) {
  return render(ui, { wrapper: Wrapper });
}
