// Package billing charges orders through the billing service.
package billing

import (
	"fmt"
	"net/http"
	"strings"
)

// Client sends requests to the billing service.
type Client struct {
	HTTP *http.Client
}

// Charge asks the billing service to charge an order.
func (c *Client) Charge(orderID string) error {
	body := strings.NewReader(fmt.Sprintf(`{"order": %q}`, orderID))
	res, err := c.HTTP.Post("https://billing.example.com/charges", "application/json", body)
	if err != nil {
		return err
	}
	defer res.Body.Close()

	if res.StatusCode >= 400 {
		return fmt.Errorf("billing returned %d", res.StatusCode)
	}
	return nil
}
