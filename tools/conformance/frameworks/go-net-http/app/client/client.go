// Package client calls every route of the shop.
package client

import (
	"errors"
	"io"
	"net/http"
	"net/url"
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
	switch resp.StatusCode {
	case http.StatusBadRequest, http.StatusUnprocessableEntity:
		return errors.New("refused")
	}
	return nil
}

func (c *Client) AdminUsers(key string) (*http.Response, error) {
	req, err := http.NewRequest("GET", shop+"/admin/users", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-Key", key)
	return c.HTTP.Do(req)
}

func (c *Client) Item(id string) (*http.Response, error) { return c.HTTP.Get(shop + "/api/items/" + id) }

func Orders() (*http.Response, error)        { return http.Get(shop + "/orders") }
func Exact() (*http.Response, error)         { return http.Get(shop + "/exact/") }
func Any() (*http.Response, error)           { return http.Head(shop + "/any") }
func ByMethod() (*http.Response, error)      { return http.PostForm(shop+"/by-method", url.Values{}) }
func Health() (*http.Response, error)        { return http.Get(shop + "/health") }
func HealthPointer() (*http.Response, error) { return http.Get(shop + "/health-pointer") }
func Literal() (*http.Response, error)       { return http.Get(shop + "/literal") }
func ErrorNoReturn() (*http.Response, error) { return http.Get(shop + "/error-no-return") }
func HeaderTwice() (*http.Response, error)   { return http.Get(shop + "/header-twice") }
func WriteThenHeader() (*http.Response, error) {
	return http.Get(shop + "/write-then-header")
}
func ErrorThenHeader() (*http.Response, error) {
	return http.Get(shop + "/error-then-header")
}
func HeaderThenError() (*http.Response, error) {
	return http.Get(shop + "/header-then-error")
}
func Informational() (*http.Response, error) { return http.Get(shop + "/informational") }
func Nothing() (*http.Response, error)       { return http.Get(shop + "/nothing") }
func HeaderOnly() (*http.Response, error)    { return http.Get(shop + "/header-only") }
func Flushes() (*http.Response, error)       { return http.Get(shop + "/flushes") }
func Redirect() (*http.Response, error)      { return http.Get(shop + "/redirect") }
func NotFound() (*http.Response, error)      { return http.Get(shop + "/not-found") }
func Deferred() (*http.Response, error)      { return http.Get(shop + "/deferred") }
func Recovers() (*http.Response, error)      { return http.Get(shop + "/recovers") }
func Limited(body io.Reader) (*http.Response, error) {
	return http.Post(shop+"/limited", "text/plain", body)
}
func NotFoundHandler() (*http.Response, error) {
	return http.Get(shop + "/not-found-handler")
}
func RedirectHandler() (*http.Response, error) {
	return http.Get(shop + "/redirect-handler")
}
func Timeout() (*http.Response, error)       { return http.Get(shop + "/timeout") }
func Logged() (*http.Response, error)        { return http.Get(shop + "/logged") }
func Keyed() (*http.Response, error)         { return http.Get(shop + "/keyed") }
func LoggedKeyed() (*http.Response, error)   { return http.Get(shop + "/logged-keyed") }
func ForgetsReturn() (*http.Response, error) { return http.Get(shop + "/forgets-return") }
func SetsFirst() (*http.Response, error)     { return http.Get(shop + "/sets-first") }
func Brewed() (*http.Response, error)        { return http.Get(shop + "/brewed") }
func Items() (*http.Response, error)         { return http.Get(shop + "/api/items") }
