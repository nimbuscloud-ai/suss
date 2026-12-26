// Package client calls every route of the shop.
package client

import (
	"errors"
	"io"
	"net/http"
)

const shop = "https://shop.example.com"

var ErrNoOrder = errors.New("no such order")

type Client struct{ HTTP *http.Client }

func (c *Client) Order(id string) (*http.Response, error) {
	resp, err := c.HTTP.Get(shop + "/orders/" + id)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode == http.StatusNotFound {
		return nil, ErrNoOrder
	}
	return resp, nil
}

func (c *Client) Create(body io.Reader) error {
	resp, err := c.HTTP.Post(shop+"/orders", "application/json", body)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusBadRequest {
		return errors.New("refused")
	}
	return nil
}

func (c *Client) send(method, path string) (*http.Response, error) {
	req, err := http.NewRequest(method, shop+path, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-Key", "1")
	return c.HTTP.Do(req)
}

func (c *Client) MethodsFirst() (*http.Response, error) { return c.send("PUT", "/methods-first") }
func (c *Client) Split() (*http.Response, error)        { return c.send("DELETE", "/split") }
func (c *Client) Users() (*http.Response, error)        { return c.send("GET", "/api/users") }
func (c *Client) Refunded() (*http.Response, error)     { return c.send("POST", "/hooks/refunded") }
func (c *Client) AdminOrder(id string) (*http.Response, error) {
	return c.send("GET", "/api/admin/orders/"+id)
}

func Orders() (*http.Response, error) { return http.Get(shop + "/orders") }
func OrderExists(id string) (*http.Response, error) {
	return http.Head(shop + "/orders/" + id)
}
func Any() (*http.Response, error)         { return http.Head(shop + "/any") }
func Health() (*http.Response, error)      { return http.Get(shop + "/health") }
func Chained() (*http.Response, error)     { return http.Get(shop + "/chained") }
func Both() (*http.Response, error)        { return http.Post(shop+"/both", "text/plain", nil) }
func Factory() (*http.Response, error)     { return http.Get(shop + "/factory") }
func HeaderTwice() (*http.Response, error) { return http.Get(shop + "/header-twice") }
func Redirect() (*http.Response, error)    { return http.Get(shop + "/redirect") }
func Flushes() (*http.Response, error)     { return http.Get(shop + "/flushes") }
func Nothing() (*http.Response, error)     { return http.Get(shop + "/nothing") }
func Search() (*http.Response, error)      { return http.Get(shop + "/search?q=lamp") }
func Items() (*http.Response, error)       { return http.Get(shop + "/v1/items") }
func API() (*http.Response, error)         { return http.Get(shop + "/api") }
func Paid() (*http.Response, error)        { return http.Post(shop+"/hooks/paid", "text/plain", nil) }
