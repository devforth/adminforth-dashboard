export type PluginOptions = {
	/**
	 * ResourceId of a resource that stores dashboard configs.
	 *
	 * Expected columns: id, slug, label, revision, config (JSON).
	 */
	dashboardConfigsResourceId: string;
	/**
	 * Roles allowed to edit dashboards, groups, and widgets.
	 * Defaults to ['superadmin'].
	 */
	editRoles?: string[];
	/**
	 * Roles allowed to view dashboards without editing them.
	 * Roles listed in editRoles can always view dashboards.
	 * Defaults to [].
	 */
	viewRoles?: string[];
	/**
	 * @deprecated Will be removed in the version for AdminForth v5. With `@adminforth/mcp` 3.7.1 or newer it changes
	 * nothing: the AI agent always asks the user for approval before it changes dashboards, groups, or widgets.
	 */
	agentEditsRequireApproval?: boolean;
};
