import type { ModelProtocol } from "@workspace/shared/model";

import { providerIconKey } from "../lib/provider-icon";
import { BrandIcon } from "./brand-icon";

interface ProviderLogoProps {
  name: string;
  /** The API URL that can match a provider preset. */
  baseURL: string;
  /** The protocol gives the last brand image. */
  protocol: ModelProtocol;
  className?: string;
}

/** The image of a provider. A provider with no match gets the neutral image. */
export function ProviderLogo({
  name,
  baseURL,
  protocol,
  className,
}: ProviderLogoProps) {
  return (
    <BrandIcon
      className={className}
      name={providerIconKey({ name, baseURL, protocol })}
    />
  );
}
