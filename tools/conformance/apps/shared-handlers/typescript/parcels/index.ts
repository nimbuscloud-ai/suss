/** Other projects install this package and pass it responses of their own. */
export async function readParcel(response: Response) {
  if (response.status === 451) {
    return null;
  }

  return response.json();
}
