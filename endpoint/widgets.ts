import type { AdminUser, IHttpServer } from 'adminforth';
import { randomUUID } from 'crypto';
import type {
  ChartDashboardWidgetConfig,
  DashboardConfig,
  DashboardVariables,
  DashboardWidgetConfig,
  GaugeCardWidgetConfig,
  KpiCardWidgetConfig,
  PivotTableWidgetConfig,
  QueryConfig,
  TableWidgetConfig,
} from '../custom/model/dashboard.types.js';
import {
  ConfigureBarChartWidgetRequestZodSchema,
  ConfigureFunnelChartWidgetRequestZodSchema,
  ConfigureGaugeCardWidgetRequestZodSchema,
  ConfigureHistogramChartWidgetRequestZodSchema,
  ConfigureKpiCardWidgetRequestZodSchema,
  ConfigureLineChartWidgetRequestZodSchema,
  ConfigurePieChartWidgetRequestZodSchema,
  ConfigurePivotTableWidgetRequestZodSchema,
  ConfigureStackedBarChartWidgetRequestZodSchema,
  ConfigureTableWidgetRequestZodSchema,
  DashboardMutationResponseZodSchema,
  DashboardWidgetDataResponseZodSchema,
  GroupIdRequestZodSchema,
  MoveWidgetRequestZodSchema,
  SetWidgetConfigRequestZodSchema,
  WidgetDataRequestZodSchema,
  WidgetIdRequestZodSchema,
} from '../schema/api.js';
import type { DashboardRecord, PersistedDashboardResponse } from '../services/dashboardConfigService.js';
import { findFieldWithoutOperator } from '../services/dashboardFilterService.js';
import { DashboardWidgetDataAccessError } from '../services/widgetDataService.js';

type ConfigurableWidgetConfig =
  | Omit<TableWidgetConfig, 'id' | 'group_id' | 'order'>
  | Omit<KpiCardWidgetConfig, 'id' | 'group_id' | 'order'>
  | Omit<GaugeCardWidgetConfig, 'id' | 'group_id' | 'order'>
  | Omit<ChartDashboardWidgetConfig, 'id' | 'group_id' | 'order'>
  | Omit<PivotTableWidgetConfig, 'id' | 'group_id' | 'order'>;

type ConfigureWidgetRequest = {
  slug: string;
  widgetId: string;
  config: ConfigurableWidgetConfig;
};

type EndpointRequestSchema = Parameters<IHttpServer['endpoint']>[0]['request_schema'];

type WidgetEndpointsContext = {
  agentEditsRequireApproval: boolean;
  canEditDashboard: (adminUser: AdminUser) => boolean;
  canViewDashboard: (adminUser: AdminUser) => boolean;
  getDashboardRecord: (slug: string) => Promise<DashboardRecord | null>;
  parseStoredDashboardConfig: (config: unknown) => DashboardConfig;
  persistDashboardConfig: (
    dashboard: DashboardRecord,
    config: DashboardConfig,
  ) => Promise<PersistedDashboardResponse>;
  updateDashboardConfig: (
    slug: string,
    mutateConfig: (config: DashboardConfig, dashboard: DashboardRecord) => DashboardConfig | null | Promise<DashboardConfig | null>,
  ) => Promise<PersistedDashboardResponse | null>;
  getAgentResourceError: (query: QueryConfig | undefined, adminUser: AdminUser) => string | null;
  getWidgetData: (
    widget: DashboardWidgetConfig,
    options: {
      adminUser: AdminUser,
      request?: {
        headers: Record<string, string>,
        query: Record<string, string>,
        cookies: Array<{ key: string, value: string }>,
        requestUrl: string,
      },
      pagination?: { page: number, pageSize: number },
      variables?: DashboardVariables,
    },
  ) => Promise<unknown>;
};

function getFilterError({ query }: ConfigurableWidgetConfig) {
  // an empty widget has no query
  if (!query) {
    return null;
  }

  const sources = query.source === 'steps' ? query.steps : [query];
  const field = sources
    .flatMap((source) => [source.filters, ...(source.select ?? []).map((item) => 'agg' in item ? item.filters : undefined)])
    .map(findFieldWithoutOperator)
    .find((item) => item !== undefined);

  return field === undefined ? null : `Filter on field "${field}" has no operator, add one such as eq, gte or in`;
}

async function replaceWidgetConfig(
  ctx: WidgetEndpointsContext,
  adminUser: AdminUser,
  slug: string,
  widgetId: string,
  widgetConfig: ConfigurableWidgetConfig,
) {
  let mutationError: string | null = null;
  const updatedDashboard = await ctx.updateDashboardConfig(slug, (config) => {
    const widget = config.widgets.find((item) => item.id === widgetId);

    if (!widget) {
      mutationError = 'Dashboard widget not found';
      return null;
    }

    mutationError = ctx.getAgentResourceError(widgetConfig.query, adminUser);
    if (mutationError) {
      return null;
    }

    const nextWidget: DashboardWidgetConfig = {
      ...widgetConfig,
      id: widget.id,
      group_id: widget.group_id,
      order: widget.order,
    } as DashboardWidgetConfig;

    return {
      ...config,
      widgets: config.widgets.map((item) => item.id === widgetId
        ? nextWidget
        : item),
    };
  });

  return {
    updatedDashboard,
    mutationError,
  };
}

function registerConfigureWidgetEndpoint(
  server: IHttpServer,
  ctx: WidgetEndpointsContext,
  options: {
    path: string;
    description: string;
    requestSchema: EndpointRequestSchema;
  },
) {
  server.endpoint({
    method: 'POST',
    path: options.path,
    agent: {
      requiresHumanApproval: ctx.agentEditsRequireApproval,
      idempotent: true,
      callsExternalServices: false,
    },
    description: options.description,
    request_schema: options.requestSchema,
    response_schema: DashboardMutationResponseZodSchema,
    handler: async ({ body, adminUser, response }) => {
      if (!ctx.canEditDashboard(adminUser)) {
        response.setStatus(403);
        return { ok: false, error: 'Dashboard edit is not allowed' };
      }

      const request = body as ConfigureWidgetRequest;
      const filterError = getFilterError(request.config);

      if (filterError) {
        response.setStatus(400);
        return { ok: false, error: filterError };
      }

      const { updatedDashboard, mutationError } = await replaceWidgetConfig(
        ctx,
        adminUser,
        request.slug,
        request.widgetId,
        request.config,
      );

      if (!updatedDashboard) {
        response.setStatus(404);
        return { ok: false, error: 'Dashboard not found' };
      }

      if (mutationError) {
        response.setStatus(404);
        return { ok: false, error: mutationError };
      }

      return { ok: true };
    },
  });
}

export function registerWidgetEndpoints(
  server: IHttpServer,
  ctx: WidgetEndpointsContext,
) {
  server.endpoint({
    method: 'POST',
    path: '/dashboard/add_dashboard_widget',
    agent: {
      requiresHumanApproval: false,
      callsExternalServices: false,
    },
    description: 'Adds a new empty widget to a dashboard group. Superadmin only.',
    request_schema: GroupIdRequestZodSchema,
    response_schema: DashboardMutationResponseZodSchema,
    handler: async ({ body, adminUser, response }) => {
      if (!ctx.canEditDashboard(adminUser)) {
        response.setStatus(403);
        return { ok: false, error: 'Dashboard edit is not allowed' };
      }

      let mutationError: string | null = null;
      let widgetId: string | null = null;
      const updatedDashboard = await ctx.updateDashboardConfig(body.slug, (config) => {
        const group = config.groups.find((item) => item.id === body.groupId);

        if (!group) {
          mutationError = 'Dashboard group not found';
          return null;
        }

        const nextOrder = config.widgets.filter((item) => item.group_id === body.groupId).length + 1;
        const widget: DashboardWidgetConfig = {
          id: `widget_${randomUUID()}`,
          group_id: body.groupId,
          label: 'New widget',
          size: 'small',
          order: nextOrder,
          target: 'empty',
        };
        widgetId = widget.id;

        return {
          ...config,
          widgets: [...config.widgets, widget],
        };
      });

      if (!updatedDashboard) {
        response.setStatus(404);
        return { ok: false, error: 'Dashboard not found' };
      }

      if (mutationError) {
        response.setStatus(404);
        return { ok: false, error: mutationError };
      }

      return { ok: true, widgetId };
    },
  });

  server.endpoint({
    method: 'POST',
    path: '/dashboard/move_dashboard_widget',
    agent: {
      requiresHumanApproval: false,
      callsExternalServices: false,
    },
    description: 'Moves a dashboard widget up or down inside its group. Superadmin only.',
    request_schema: MoveWidgetRequestZodSchema,
    response_schema: DashboardMutationResponseZodSchema,
    handler: async ({ body, adminUser, response }) => {
      if (!ctx.canEditDashboard(adminUser)) {
        response.setStatus(403);
        return { ok: false, error: 'Dashboard edit is not allowed' };
      }

      let mutationError: string | null = null;
      const updatedDashboard = await ctx.updateDashboardConfig(body.slug, (config) => {
        const widget = config.widgets.find((item) => item.id === body.widgetId);

        if (!widget) {
          mutationError = 'Dashboard widget not found';
          return null;
        }

        const sortedWidgets = config.widgets
          .filter((item) => item.group_id === widget.group_id)
          .sort((a, b) => a.order - b.order);
        const currentIndex = sortedWidgets.findIndex((item) => item.id === body.widgetId);
        const targetIndex = body.direction === 'up' ? currentIndex - 1 : currentIndex + 1;

        if (targetIndex < 0 || targetIndex >= sortedWidgets.length) {
          return null;
        }

        const reorderedWidgets = [...sortedWidgets];
        const [movedWidget] = reorderedWidgets.splice(currentIndex, 1);
        reorderedWidgets.splice(targetIndex, 0, movedWidget);
        const reorderedWidgetIds = new Map(reorderedWidgets.map((item, index) => [item.id, index + 1]));

        return {
          ...config,
          widgets: config.widgets.map((item) => ({
            ...item,
            order: reorderedWidgetIds.get(item.id) ?? item.order,
          })),
        };
      });

      if (!updatedDashboard) {
        response.setStatus(404);
        return { ok: false, error: 'Dashboard not found' };
      }

      if (mutationError) {
        response.setStatus(404);
        return { ok: false, error: mutationError };
      }

      return { ok: true };
    },
  });

  server.endpoint({
    method: 'POST',
    path: '/dashboard/remove_dashboard_widget',
    agent: {
      requiresHumanApproval: ctx.agentEditsRequireApproval,
      idempotent: true,
      callsExternalServices: false,
    },
    description: 'Removes one dashboard widget by id. Superadmin only.',
    request_schema: WidgetIdRequestZodSchema,
    response_schema: DashboardMutationResponseZodSchema,
    handler: async ({ body, adminUser, response }) => {
      if (!ctx.canEditDashboard(adminUser)) {
        response.setStatus(403);
        return { ok: false, error: 'Dashboard edit is not allowed' };
      }

      let mutationError: string | null = null;
      const updatedDashboard = await ctx.updateDashboardConfig(body.slug, (config) => {
        const nextWidgets = config.widgets.filter((item) => item.id !== body.widgetId);

        if (nextWidgets.length === config.widgets.length) {
          mutationError = 'Dashboard widget not found';
          return null;
        }

        return {
          ...config,
          widgets: nextWidgets,
        };
      });

      if (!updatedDashboard) {
        response.setStatus(404);
        return { ok: false, error: 'Dashboard not found' };
      }

      if (mutationError) {
        response.setStatus(404);
        return { ok: false, error: mutationError };
      }

      return { ok: true };
    },
  });


  server.endpoint({
    method: 'POST',
    path: '/dashboard/set_widget_config',
    agent: {
      requiresHumanApproval: ctx.agentEditsRequireApproval,
      idempotent: true,
      callsExternalServices: false,
    },
    description: 'Replaces editable JSON configuration for a dashboard widget while preserving widget id, group id, and order. Superadmin only.',
    request_schema: SetWidgetConfigRequestZodSchema,
    response_schema: DashboardMutationResponseZodSchema,
    handler: async ({ body, adminUser, response }) => {
      if (!ctx.canEditDashboard(adminUser)) {
        response.setStatus(403);
        return { ok: false, error: 'Dashboard edit is not allowed' };
      }

      const request = body as ConfigureWidgetRequest;
      const filterError = getFilterError(request.config);

      if (filterError) {
        response.setStatus(400);
        return { ok: false, error: filterError };
      }

      const { updatedDashboard, mutationError } = await replaceWidgetConfig(ctx, adminUser, request.slug, request.widgetId, request.config);

      if (!updatedDashboard) {
        response.setStatus(404);
        return { ok: false, error: 'Dashboard not found' };
      }

      if (mutationError) {
        response.setStatus(404);
        return { ok: false, error: mutationError };
      }

      return { ok: true };
    },
  });

  registerConfigureWidgetEndpoint(server, ctx, {
    path: '/dashboard/configure_table_widget',
    description: 'Configures an existing dashboard widget as a table. Superadmin only.',
    requestSchema: ConfigureTableWidgetRequestZodSchema,
  });

  registerConfigureWidgetEndpoint(server, ctx, {
    path: '/dashboard/configure_kpi_card_widget',
    description: 'Configures an existing dashboard widget as a KPI card. Superadmin only.',
    requestSchema: ConfigureKpiCardWidgetRequestZodSchema,
  });

  registerConfigureWidgetEndpoint(server, ctx, {
    path: '/dashboard/configure_gauge_card_widget',
    description: 'Configures an existing dashboard widget as a gauge card. Superadmin only.',
    requestSchema: ConfigureGaugeCardWidgetRequestZodSchema,
  });

  registerConfigureWidgetEndpoint(server, ctx, {
    path: '/dashboard/configure_pivot_table_widget',
    description: 'Configures an existing dashboard widget as a pivot table. Superadmin only.',
    requestSchema: ConfigurePivotTableWidgetRequestZodSchema,
  });

  registerConfigureWidgetEndpoint(server, ctx, {
    path: '/dashboard/configure_line_chart_widget',
    description: 'Configures an existing dashboard widget as a line chart. Superadmin only.',
    requestSchema: ConfigureLineChartWidgetRequestZodSchema,
  });

  registerConfigureWidgetEndpoint(server, ctx, {
    path: '/dashboard/configure_bar_chart_widget',
    description: 'Configures an existing dashboard widget as a bar chart. Superadmin only.',
    requestSchema: ConfigureBarChartWidgetRequestZodSchema,
  });

  registerConfigureWidgetEndpoint(server, ctx, {
    path: '/dashboard/configure_stacked_bar_chart_widget',
    description: 'Configures an existing dashboard widget as a stacked bar chart. Superadmin only.',
    requestSchema: ConfigureStackedBarChartWidgetRequestZodSchema,
  });

  registerConfigureWidgetEndpoint(server, ctx, {
    path: '/dashboard/configure_pie_chart_widget',
    description: 'Configures an existing dashboard widget as a pie chart. Superadmin only.',
    requestSchema: ConfigurePieChartWidgetRequestZodSchema,
  });

  registerConfigureWidgetEndpoint(server, ctx, {
    path: '/dashboard/configure_histogram_chart_widget',
    description: 'Configures an existing dashboard widget as a histogram chart. Superadmin only.',
    requestSchema: ConfigureHistogramChartWidgetRequestZodSchema,
  });

  registerConfigureWidgetEndpoint(server, ctx, {
    path: '/dashboard/configure_funnel_chart_widget',
    description: 'Configures an existing dashboard widget as a funnel chart. Superadmin only.',
    requestSchema: ConfigureFunnelChartWidgetRequestZodSchema,
  });

  server.endpoint({
    method: 'POST',
    path: '/dashboard/get_dashboard_widget_data',
    description: 'Loads widget data for one dashboard widget by dashboard slug and widget id.',
    agent: {
      onlyReadsData: true,
      callsExternalServices: false,
    },
    request_schema: WidgetDataRequestZodSchema,
    response_schema: DashboardWidgetDataResponseZodSchema,
    handler: async ({ body, adminUser, response, headers, query, cookies, requestUrl }) => {
      if (!ctx.canViewDashboard(adminUser)) {
        response.setStatus(403);
        return { error: 'Dashboard data access is not allowed' };
      }

      const dashboard = await ctx.getDashboardRecord(body.slug);

      if (!dashboard) {
        response.setStatus(404);
        return { error: 'Dashboard not found' };
      }

      const config = ctx.parseStoredDashboardConfig(dashboard.config);
      const widget = config.widgets.find((item) => item.id === body.widgetId);

      if (!widget) {
        response.setStatus(404);
        return { error: 'Dashboard widget not found' };
      }

      try {
        return {
          widget,
          data: await ctx.getWidgetData(widget, {
            adminUser,
            request: { headers, query, cookies, requestUrl },
            pagination: body.pagination,
            variables: widget.variables,
          }),
        };
      } catch (error) {
        if (error instanceof DashboardWidgetDataAccessError) {
          response.setStatus(403);
          return { error: error.message };
        }

        throw error;
      }
    },
  });
}
