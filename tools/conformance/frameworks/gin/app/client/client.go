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
	req, err := http.NewRequest(http.MethodPost, shop+"/orders", body)
	if err != nil {
		return err
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnprocessableEntity {
		return errors.New("refused")
	}
	return nil
}

func (c *Client) Replace(id string, body io.Reader) error {
	req, err := http.NewRequest(http.MethodPut, shop+"/orders/"+id, body)
	if err != nil {
		return err
	}
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusBadRequest {
		return errors.New("refused")
	}
	return nil
}

func (c *Client) Rename(id string, body io.Reader) (*http.Response, error) {
	req, err := http.NewRequest(http.MethodPatch, shop+"/orders/"+id, body)
	if err != nil {
		return nil, err
	}
	return c.HTTP.Do(req)
}

func (c *Client) Remove(id string) (*http.Response, error) {
	req, err := http.NewRequest(http.MethodDelete, shop+"/orders/"+id, nil)
	if err != nil {
		return nil, err
	}
	return c.HTTP.Do(req)
}

func (c *Client) AdminUsers(key, role string) (*http.Response, error) {
	req, err := http.NewRequest("GET", shop+"/admin/users", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-Key", key)
	req.Header.Set("X-Role", role)
	return c.HTTP.Do(req)
}

func Orders() (*http.Response, error)  { return http.Get(shop + "/orders") }
func Any() (*http.Response, error)     { return http.Head(shop + "/any") }
func Either() (*http.Response, error)  { return http.Get(shop + "/either") }
func Literal() (*http.Response, error) { return http.Get(shop + "/literal") }
func EitherAgain() (*http.Response, error) {
	return http.Post(shop+"/either", "text/plain", nil)
}
func Factory() (*http.Response, error)        { return http.Get(shop + "/factory") }
func Standard() (*http.Response, error)       { return http.Get(shop + "/standard") }
func Handler() (*http.Response, error)        { return http.Get(shop + "/handler") }
func NoReturn() (*http.Response, error)       { return http.Get(shop + "/no-return") }
func AbortNoReturn() (*http.Response, error)  { return http.Get(shop + "/abort-no-return") }
func AbortWithError() (*http.Response, error) { return http.Get(shop + "/abort-with-error") }
func StatusThenJSON() (*http.Response, error) { return http.Get(shop + "/status-then-json") }
func StatusThenEncode() (*http.Response, error) {
	return http.Get(shop + "/status-then-encode")
}
func Writer() (*http.Response, error)     { return http.Get(shop + "/writer") }
func OnlyStatus() (*http.Response, error) { return http.Get(shop + "/only-status") }
func Nothing() (*http.Response, error)    { return http.Get(shop + "/nothing") }
func Redirect() (*http.Response, error)   { return http.Get(shop + "/redirect") }
func Deferred() (*http.Response, error)   { return http.Get(shop + "/deferred") }
func Manifest() (*http.Response, error)   { return http.Get(shop + "/manifest") }
func BeforeUse() (*http.Response, error)  { return http.Get(shop + "/before-use") }
func AfterUse() (*http.Response, error)   { return http.Get(shop + "/after-use") }
func OpenOrders() (*http.Response, error) { return http.Get(shop + "/open/orders") }
func Reports() (*http.Response, error)    { return http.Get(shop + "/admin/reports") }
func Report(id string) (*http.Response, error) {
	return http.Get(shop + "/admin/reports/" + id)
}
func Paid() (*http.Response, error)     { return http.Post(shop+"/hooks/paid", "text/plain", nil) }
func Refunded() (*http.Response, error) { return http.Post(shop+"/hooks/refunded", "text/plain", nil) }
