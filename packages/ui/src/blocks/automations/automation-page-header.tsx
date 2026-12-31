import { Link } from "@tanstack/react-router";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@workspace/ui/components/breadcrumb";
import { useTranslation } from "react-i18next";

import { PageBreadcrumbHeader } from "../page/page-header";

/**
 * The top bar of an Automation page.
 *
 * The page title is the last breadcrumb item, and the breadcrumb carries the
 * way back to the Automations list.
 */
export function AutomationPageHeader({ title }: { readonly title: string }) {
  const { t } = useTranslation();

  return (
    <PageBreadcrumbHeader border srTitle={title}>
      <Breadcrumb className="min-w-0 flex-1">
        <BreadcrumbList className="flex-nowrap gap-1">
          <BreadcrumbItem className="shrink-0">
            <Link
              className="transition-colors hover:text-foreground"
              search={{}}
              to="/automations"
            >
              {t("automations.myAutomations")}
            </Link>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem className="min-w-0">
            <BreadcrumbPage className="truncate font-medium">
              {title}
            </BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
    </PageBreadcrumbHeader>
  );
}
