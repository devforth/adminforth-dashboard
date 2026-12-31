import { ref, watch, type Ref } from 'vue'
import { dashboardApi } from '../api/dashboardApi.js'

export function useDashboardConfig(slug: Ref<string>) {
  const data = ref<Awaited<ReturnType<typeof dashboardApi.getDashboardConfig>> | null>(null)
  const isLoading = ref(false)
  const isFetching = ref(false)
  const error = ref<unknown>(null)
  let lastRequestId = 0

  async function refetch() {
    if (!slug.value) {
      data.value = null
      error.value = null
      return null
    }

    // an answer that arrives after a newer request was sent is dropped
    const requestId = ++lastRequestId
    isFetching.value = true
    if (data.value === null) {
      isLoading.value = true
    }

    try {
      const response = await dashboardApi.getDashboardConfig(slug.value)
      if (requestId !== lastRequestId) {
        return null
      }

      data.value = response
      error.value = null
      return response
    } catch (e) {
      if (requestId !== lastRequestId) {
        return null
      }

      error.value = e
      throw e
    } finally {
      if (requestId === lastRequestId) {
        isFetching.value = false
        isLoading.value = false
      }
    }
  }

  watch(
    slug,
    () => {
      // after a rename the page already holds the dashboard under its new slug
      if (data.value?.slug !== slug.value) {
        data.value = null
      }

      void refetch()
    },
    { immediate: true },
  )

  return {
    data,
    isLoading,
    isFetching,
    error,
    refetch,
  }
}